import { describe, expect, it, vi } from 'vitest'
import type { CrowdrecRecording, RecordingSnapshot } from './index'
import { CrowdrecPlayer } from './player'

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

interface FakeRecordingOptions {
  readonly lastModelTimeMs?: number
  readonly snapshotCount?: number
}

function makeFakeRecording(options: FakeRecordingOptions = {}) {
  const last = options.lastModelTimeMs ?? 60000
  const count = options.snapshotCount ?? 61
  const indexFor = (timeMs: number) =>
    Math.min(count - 1, Math.max(0, Math.floor(timeMs / 1000)))
  const findSnapshotIndexAtTime = vi.fn(async (timeMs: number) =>
    indexFor(timeMs),
  )
  const getSnapshot = vi.fn(async (index: number) =>
    makeSnapshot(index, index * 1000),
  )
  const getSnapshotAtTime = vi.fn(async (timeMs: number) => {
    const index = indexFor(timeMs)
    return makeSnapshot(index, index * 1000)
  })
  const recording = {
    firstModelTimeMs: 0,
    lastModelTimeMs: last,
    snapshotCount: count,
    agents: [],
    findSnapshotIndexAtTime,
    getSnapshot,
    getSnapshotAtTime,
  } as unknown as CrowdrecRecording
  return { recording, findSnapshotIndexAtTime, getSnapshot, getSnapshotAtTime }
}

describe('CrowdrecPlayer: гонки pause/advance/seek', () => {
  it('pause отменяет запоздалый advance и не сдвигает время/кадр', async () => {
    const fake = makeFakeRecording({
      lastModelTimeMs: 60000,
      snapshotCount: 61,
    })
    const lateSnapshot = deferred<RecordingSnapshot>()
    const initialSnapshot = makeSnapshot(0, 0)
    fake.getSnapshotAtTime.mockResolvedValueOnce(initialSnapshot)
    fake.getSnapshot.mockImplementation((index: number) => {
      if (index === 60) return lateSnapshot.promise
      return Promise.resolve(makeSnapshot(index, index * 1000))
    })
    const player = await CrowdrecPlayer.open(fake.recording, { speed: 2 })
    player.play()
    const advancePromise = player.advance(30000)
    await vi.waitFor(() => expect(fake.getSnapshot).toHaveBeenCalledWith(60))
    player.pause()
    lateSnapshot.resolve(makeSnapshot(60, 60000))
    const state = await advancePromise
    expect(state.playing).toBe(false)
    expect(state.modelTimeMs).toBe(0)
    expect(state.snapshotIndex).toBe(0)
    expect(player.isPlaying).toBe(false)
    expect(player.modelTimeMs).toBe(0)
    expect(player.snapshot.index).toBe(0)
  })

  it('последний seek побеждает: старый холодный seek не перезаписывает новый', async () => {
    const fake = makeFakeRecording({
      lastModelTimeMs: 100000,
      snapshotCount: 101,
    })
    const coldSeek = deferred<RecordingSnapshot>()
    fake.getSnapshotAtTime.mockResolvedValueOnce(makeSnapshot(0, 0))
    fake.getSnapshot.mockImplementation((index: number) => {
      if (index === 100) return coldSeek.promise
      return Promise.resolve(makeSnapshot(index, index * 1000))
    })
    const player = await CrowdrecPlayer.open(fake.recording)
    const slowSeek = player.seek(100000)
    await vi.waitFor(() => expect(fake.getSnapshot).toHaveBeenCalledWith(100))
    const fastSeek = await player.seek(0)
    expect(fastSeek.modelTimeMs).toBe(0)
    expect(fastSeek.snapshotIndex).toBe(0)
    coldSeek.resolve(makeSnapshot(100, 100000))
    await slowSeek
    const finalState = player.getState()
    expect(finalState.modelTimeMs).toBe(0)
    expect(finalState.snapshotIndex).toBe(0)
    expect(finalState.snapshot.modelTimeMs).toBe(0)
  })

  it('старый seek не перезаписывает более новый промежуточный seek', async () => {
    const fake = makeFakeRecording({
      lastModelTimeMs: 100000,
      snapshotCount: 101,
    })
    const first = deferred<RecordingSnapshot>()
    const second = deferred<RecordingSnapshot>()
    fake.getSnapshotAtTime.mockResolvedValueOnce(makeSnapshot(0, 0))
    fake.getSnapshot.mockImplementation((index: number) => {
      if (index === 10) return first.promise
      if (index === 20) return second.promise
      return Promise.resolve(makeSnapshot(index, index * 1000))
    })
    const player = await CrowdrecPlayer.open(fake.recording)
    const seekA = player.seek(10000)
    await vi.waitFor(() => expect(fake.getSnapshot).toHaveBeenCalledWith(10))
    const seekB = player.seek(20000)
    await vi.waitFor(() => expect(fake.getSnapshot).toHaveBeenCalledWith(20))
    second.resolve(makeSnapshot(20, 20000))
    await seekB
    first.resolve(makeSnapshot(10, 10000))
    await seekA
    expect(player.modelTimeMs).toBe(20000)
    expect(player.snapshot.index).toBe(20)
  })

  it('частые advance без ожидания накапливают время и не зависают', async () => {
    const fake = makeFakeRecording({
      lastModelTimeMs: 60000,
      snapshotCount: 61,
    })
    fake.getSnapshotAtTime.mockResolvedValueOnce(makeSnapshot(0, 0))
    const player = await CrowdrecPlayer.open(fake.recording, { speed: 2 })
    player.play()
    const advances = Array.from({ length: 20 }, () => player.advance(16))
    await Promise.all(advances)
    expect(player.modelTimeMs).toBe(20 * 16 * 2)
    expect(player.isPlaying).toBe(true)
    expect(player.snapshot.index).toBe(0)
  })

  it('частые advance с медленным чтением кадра не теряют время и применяют последний кадр', async () => {
    const fake = makeFakeRecording({
      lastModelTimeMs: 60000,
      snapshotCount: 61,
    })
    const targetFrame = deferred<RecordingSnapshot>()
    fake.getSnapshotAtTime.mockResolvedValueOnce(makeSnapshot(0, 0))
    fake.getSnapshot.mockImplementation((index: number) => {
      if (index === 1) return targetFrame.promise
      return Promise.resolve(makeSnapshot(index, index * 1000))
    })
    const player = await CrowdrecPlayer.open(fake.recording, { speed: 1 })
    player.play()
    const first = player.advance(600)
    const second = player.advance(600)
    await vi.waitFor(() => expect(fake.getSnapshot).toHaveBeenCalledWith(1))
    targetFrame.resolve(makeSnapshot(1, 1000))
    await Promise.all([first, second])
    expect(player.modelTimeMs).toBe(1200)
    expect(player.snapshot.index).toBe(1)
    expect(player.isPlaying).toBe(true)
  })

  it('после pause и play новые кадры продолжают от удержанного времени', async () => {
    const fake = makeFakeRecording({
      lastModelTimeMs: 60000,
      snapshotCount: 61,
    })
    fake.getSnapshotAtTime.mockResolvedValueOnce(makeSnapshot(0, 0))
    const player = await CrowdrecPlayer.open(fake.recording, { speed: 1 })
    player.play()
    const staleAdvance = player.advance(500)
    player.pause()
    await staleAdvance
    expect(player.modelTimeMs).toBe(0)
    player.play()
    await player.advance(1000)
    expect(player.modelTimeMs).toBe(1000)
    expect(player.snapshot.index).toBe(1)
    expect(player.isPlaying).toBe(true)
  })

  it('seek во время воспроизведения отменяет старый кадр и продолжает с новой точки', async () => {
    const fake = makeFakeRecording({
      lastModelTimeMs: 60000,
      snapshotCount: 61,
    })
    const oldAdvanceFrame = deferred<RecordingSnapshot>()
    fake.getSnapshotAtTime.mockResolvedValueOnce(makeSnapshot(0, 0))
    fake.getSnapshot.mockImplementation((index: number) => {
      if (index === 1) return oldAdvanceFrame.promise
      return Promise.resolve(makeSnapshot(index, index * 1000))
    })
    const player = await CrowdrecPlayer.open(fake.recording, { speed: 1 })
    player.play()
    const oldAdvance = player.advance(1000)
    await vi.waitFor(() => expect(fake.getSnapshot).toHaveBeenCalledWith(1))
    const seeked = await player.seek(5000)
    expect(seeked.modelTimeMs).toBe(5000)
    expect(seeked.snapshotIndex).toBe(5)
    oldAdvanceFrame.resolve(makeSnapshot(1, 1000))
    await oldAdvance
    expect(player.modelTimeMs).toBe(5000)
    expect(player.snapshot.index).toBe(5)
    await player.advance(1000)
    expect(player.modelTimeMs).toBe(6000)
    expect(player.snapshot.index).toBe(6)
  })
})
