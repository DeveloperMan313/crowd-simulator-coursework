import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CrowdrecFormatError,
  type CrowdrecRecording,
  type RecordingSnapshot,
} from '@/engine/recording'
import { useRecordingPlayer } from './use-recording-player'
import { experiments } from './experiments'

const recordingMock = vi.hoisted(() => ({
  readCrowdrec: vi.fn(),
}))

vi.mock('@/engine/recording', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/engine/recording')>()
  return {
    ...actual,
    readCrowdrec: recordingMock.readCrowdrec,
  }
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeSnapshot(index: number, modelTimeMs: number): RecordingSnapshot {
  return {
    index,
    kind: 'interval',
    step: index * 10,
    modelTimeMs,
    elapsedSeconds: modelTimeMs / 1000,
    count: 1,
    state: {
      x: Float64Array.from([index]),
      y: Float64Array.from([2]),
      vx: Float64Array.from([1]),
      vy: Float64Array.from([0]),
      active: Uint8Array.from([1]),
    },
    goalPointIds: [null],
    insidePointIds: [null],
    points: [],
  }
}

function makeFakeRecording(options: {
  readonly firstModelTimeMs?: number
  readonly lastModelTimeMs?: number
  readonly snapshotCount?: number
} = {}) {
  const first = options.firstModelTimeMs ?? 0
  const last = options.lastModelTimeMs ?? 2000
  const count = options.snapshotCount ?? 3
  const indexFor = (timeMs: number) =>
    Math.min(count - 1, Math.max(0, Math.floor((timeMs - first) / 1000)))
  const findSnapshotIndexAtTime = vi.fn(async (timeMs: number) =>
    indexFor(timeMs),
  )
  const getSnapshot = vi.fn(async (index: number) =>
    makeSnapshot(index, first + index * 1000),
  )
  const getSnapshotAtTime = vi.fn(async (timeMs: number) =>
    makeSnapshot(indexFor(timeMs), first + indexFor(timeMs) * 1000),
  )
  const recording = {
    firstModelTimeMs: first,
    lastModelTimeMs: last,
    snapshotCount: count,
    agents: [],
    findSnapshotIndexAtTime,
    getSnapshot,
    getSnapshotAtTime,
  } as unknown as CrowdrecRecording
  return { recording, findSnapshotIndexAtTime, getSnapshot, getSnapshotAtTime }
}

function installFrameController() {
  let now = 0
  let nextId = 1
  const callbacks = new Map<number, FrameRequestCallback>()
  const requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
    const id = nextId
    nextId += 1
    callbacks.set(id, callback)
    return id
  })
  const cancelAnimationFrame = vi.fn((id: number) => {
    callbacks.delete(id)
  })
  vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)
  return {
    requestAnimationFrame,
    cancelAnimationFrame,
    step(deltaMs: number) {
      now += deltaMs
      const pending = [...callbacks.values()]
      callbacks.clear()
      for (const callback of pending) callback(now)
    },
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  recordingMock.readCrowdrec.mockReset()
})

describe('useRecordingPlayer: асинхронность и отмена', () => {
  it.each([
    ['base', 390], ['s5', 390], ['k2', 250], ['k3', 80], ['w12', 0],
  ] as const)('открывает %s у начала движения, сохраняя первые кадры', async (id, seconds) => {
    const first = Date.UTC(2026, 4, 1, 10)
    const { recording } = makeFakeRecording({
      firstModelTimeMs: first, lastModelTimeMs: first + 600000, snapshotCount: 601,
    })
    recordingMock.readCrowdrec.mockResolvedValue(recording)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response()))
    const { result } = renderHook(() => useRecordingPlayer())
    await act(() => result.current.openExperiment(experiments.find(item => item.id === id)!))
    expect(result.current.elapsedMs).toBe(seconds * 1000)
    expect(result.current.durationMs).toBe(600000)
    act(() => result.current.seek(first))
    await waitFor(() => expect(result.current.snapshot?.index).toBe(0))
  })

  it('ручной импорт отменяет загрузку эксперимента даже при совпадении имён', async () => {
    const pending = deferred<Response>()
    const fetchMock = vi.fn().mockReturnValue(pending.promise)
    vi.stubGlobal('fetch', fetchMock)
    const first = Date.UTC(2026, 4, 1, 10)
    recordingMock.readCrowdrec.mockResolvedValue(makeFakeRecording({
      firstModelTimeMs: first, lastModelTimeMs: first + 600000, snapshotCount: 601,
    }).recording)
    const { result } = renderHook(() => useRecordingPlayer())
    let opening!: Promise<void>
    act(() => { opening = result.current.openExperiment(experiments[0]!) })
    await act(() => result.current.openFile(new File([], 'base.crowdrec')))
    expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true)
    pending.resolve(new Response())
    await act(() => opening)
    expect(recordingMock.readCrowdrec).toHaveBeenCalledTimes(1)
    expect(result.current.experimentId).toBeNull()
    expect(result.current.snapshot?.index).toBe(0)
  })

  it('игнорирует устаревшее открытие, поддерживает отмену и очищает состояние', async () => {
    const firstRead = deferred<CrowdrecRecording>()
    const secondRead = deferred<CrowdrecRecording>()
    recordingMock.readCrowdrec
      .mockReturnValueOnce(firstRead.promise)
      .mockReturnValueOnce(secondRead.promise)
    const { result, unmount } = renderHook(() => useRecordingPlayer())
    let firstOpen!: Promise<void>
    act(() => {
      firstOpen = result.current.openFile(new File(['a'], 'first.crowdrec'))
    })
    expect(result.current.status).toBe('loading')
    expect(result.current.fileName).toBe('first.crowdrec')

    let secondOpen!: Promise<void>
    act(() => {
      secondOpen = result.current.openFile(new File(['b'], 'second.crowdrec'))
    })
    expect(result.current.fileName).toBe('second.crowdrec')

    const firstFake = makeFakeRecording()
    await act(async () => {
      firstRead.resolve(firstFake.recording)
      await firstOpen
    })
    expect(result.current.status).toBe('loading')
    expect(result.current.recording).toBeNull()

    const secondFake = makeFakeRecording({ lastModelTimeMs: 5000, snapshotCount: 6 })
    await act(async () => {
      secondRead.resolve(secondFake.recording)
      await secondOpen
    })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.fileName).toBe('second.crowdrec')
    expect(result.current.recording).toBe(secondFake.recording)
    expect(result.current.snapshot?.index).toBe(0)

    // Закрытие во время чтения отменяет ожидание и очищает UI-состояние.
    const thirdRead = deferred<CrowdrecRecording>()
    recordingMock.readCrowdrec.mockReturnValueOnce(thirdRead.promise)
    let thirdOpen!: Promise<void>
    act(() => {
      thirdOpen = result.current.openFile(new File(['c'], 'third.crowdrec'))
    })
    expect(result.current.status).toBe('loading')
    act(() => {
      result.current.close()
    })
    expect(result.current.status).toBe('empty')
    expect(result.current.fileName).toBeNull()
    expect(result.current.recording).toBeNull()
    expect(result.current.snapshot).toBeNull()
    await act(async () => {
      thirdRead.resolve(makeFakeRecording().recording)
      await thirdOpen
    })
    expect(result.current.status).toBe('empty')

    // Результат после размонтирования не применяется.
    const fourthRead = deferred<CrowdrecRecording>()
    recordingMock.readCrowdrec.mockReturnValueOnce(fourthRead.promise)
    const fourthOpen = result.current.openFile(new File(['d'], 'fourth.crowdrec'))
    unmount()
    await act(async () => {
      fourthRead.resolve(makeFakeRecording().recording)
      await fourthOpen
    })
  })

  it('показывает ошибку повреждённого файла', async () => {
    recordingMock.readCrowdrec.mockRejectedValueOnce(
      new CrowdrecFormatError('UNSUPPORTED_VERSION', 'Версия .crowdrec 99 не поддерживается'),
    )
    const { result } = renderHook(() => useRecordingPlayer())
    await act(async () => {
      await result.current.openFile(new File(['bad'], 'bad.crowdrec'))
    })
    expect(result.current.status).toBe('error')
    expect(result.current.error).toContain('Версия записи не поддерживается')
    expect(result.current.recording).toBeNull()
  })
})

describe('useRecordingPlayer: перемотка и воспроизведение', () => {
  it('оставляет снимок последнего seek при конкурентных запросах', async () => {
    const fake = makeFakeRecording({
      firstModelTimeMs: 0,
      lastModelTimeMs: 2000,
      snapshotCount: 3,
    })
    const snapshot2 = deferred<RecordingSnapshot>()
    const snapshot1 = deferred<RecordingSnapshot>()
    fake.getSnapshot.mockImplementation((index: number) => {
      if (index === 2) return snapshot2.promise
      if (index === 1) return snapshot1.promise
      return Promise.resolve(makeSnapshot(index, index * 1000))
    })
    recordingMock.readCrowdrec.mockResolvedValueOnce(fake.recording)
    const { result } = renderHook(() => useRecordingPlayer())
    await act(async () => {
      await result.current.openFile(new File(['record'], 'record.crowdrec'))
    })
    expect(result.current.status).toBe('ready')

    act(() => {
      result.current.seek(2000)
    })
    await waitFor(() => expect(fake.getSnapshot).toHaveBeenCalledWith(2))
    act(() => {
      result.current.seek(1000)
    })
    expect(result.current.modelTimeMs).toBe(1000)

    await act(async () => {
      snapshot2.resolve(makeSnapshot(2, 2000))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(result.current.snapshot?.index).toBe(0)
    await waitFor(() => expect(fake.getSnapshot).toHaveBeenCalledWith(1))

    await act(async () => {
      snapshot1.resolve(makeSnapshot(1, 1000))
      await Promise.resolve()
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.snapshot?.index).toBe(1))
    expect(result.current.modelTimeMs).toBe(1000)
  })

  it('двигает время кадрами с учётом скорости, удерживает паузу и чистит rAF', async () => {
    const frames = installFrameController()
    const fake = makeFakeRecording({
      firstModelTimeMs: 0,
      lastModelTimeMs: 5000,
      snapshotCount: 6,
    })
    recordingMock.readCrowdrec.mockResolvedValueOnce(fake.recording)
    const { result, unmount } = renderHook(() => useRecordingPlayer())
    await act(async () => {
      await result.current.openFile(new File(['record'], 'record.crowdrec'))
    })
    act(() => {
      result.current.setSpeed(2)
      result.current.play()
    })
    expect(result.current.playing).toBe(true)
    expect(frames.requestAnimationFrame).toHaveBeenCalled()
    act(() => {
      frames.step(0)
      frames.step(250)
    })
    expect(result.current.modelTimeMs).toBe(500)
    act(() => {
      frames.step(250)
    })
    expect(result.current.modelTimeMs).toBe(1000)
    await waitFor(() => expect(result.current.snapshot?.index).toBe(1))

    act(() => {
      result.current.pause()
    })
    expect(result.current.playing).toBe(false)
    const pausedTime = result.current.modelTimeMs
    act(() => {
      frames.step(1000)
      frames.step(1000)
    })
    expect(result.current.modelTimeMs).toBe(pausedTime)

    act(() => {
      result.current.play()
    })
    expect(result.current.playing).toBe(true)
    const callsBeforeUnmount = frames.cancelAnimationFrame.mock.calls.length
    unmount()
    expect(frames.cancelAnimationFrame.mock.calls.length).toBeGreaterThan(
      callsBeforeUnmount,
    )
  })
})
