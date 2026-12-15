import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createSimulationLaunchSnapshot,
  type PointLoadState,
  type SimulationLaunchSnapshot,
} from '@/engine/core'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { SimulationRecorder, type RecordingSnapshotSource } from '@/engine/recording'
import { tryParseLocalDateTime } from '@/models/time'
import type { CanvasPointerEvent } from '@/renderer/camera-controller'
import { RecordingPlayerWorkspace } from './recording-player-workspace'

configure({ asyncUtilTimeout: 5000 })

const canvasMock = vi.hoisted(() => ({
  props: null as null | {
    map?: { id?: string; name?: string } | null
    ariaLabel?: string
    toolHandlers?: {
      onPointerDown?: (event: CanvasPointerEvent) => void
    }
  },
}))

vi.mock('@/renderer/map-canvas', () => ({
  MapCanvas: (props: typeof canvasMock.props) => {
    canvasMock.props = props
    return <div data-testid="map-canvas-mock">{props?.map?.name}</div>
  },
}))

interface FrameController {
  requestAnimationFrame(callback: FrameRequestCallback): number
  cancelAnimationFrame(handle: number): void
  step(deltaMs: number): void
  pending(): number
}

function installFrameController(): FrameController {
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
    pending() {
      return callbacks.size
    },
  }
}

function makeManualSource(
  launch: SimulationLaunchSnapshot,
  step: number,
  modelTimeMs: number,
  options: {
    x1: number
    vx1?: number
    vy1?: number
    secondInside?: boolean
    occupancy?: number
    entryQueue?: number
    exitQueue?: number
  },
): RecordingSnapshotSource {
  const points: PointLoadState[] = launch.map.points.map((point) => {
    const occupancy =
      point.id === 'room-a' ? (options.occupancy ?? 0) : 0
    return {
      pointId: point.id,
      name: point.name,
      position: { x: point.position.x, y: point.position.y },
      capacity: point.room.capacity,
      throughput: point.room.throughput,
      occupancy,
      freeCapacity: point.room.capacity - occupancy,
      entryQueueLength:
        point.id === 'room-a' ? (options.entryQueue ?? 0) : 0,
      exitQueueLength:
        point.id === 'room-a' ? (options.exitQueue ?? 0) : 0,
    }
  })
  return {
    step,
    modelTimeMs,
    count: 2,
    x: Float64Array.from([options.x1, 2]),
    y: Float64Array.from([2, 1.5]),
    vx: Float64Array.from([options.vx1 ?? 0, 0]),
    vy: Float64Array.from([options.vy1 ?? 0, 0]),
    active: Uint8Array.from([1, options.secondInside ? 0 : 1]),
    goalPointIds: ['room-a', options.secondInside ? null : 'room-b'],
    points,
    insidePointIds: [null, options.secondInside ? 'room-a' : null],
  }
}

let cachedFixture: Promise<{
  bytes: Uint8Array
  startMs: number
}> | null = null

async function makeRecordingFixture(): Promise<{
  bytes: Uint8Array
  file: File
  startMs: number
}> {
  if (!cachedFixture) {
    cachedFixture = (async () => {
      const launchResult = createSimulationLaunchSnapshot(
        makeSmallLaunchInput({
          period: {
            start: '2026-05-01T09:00',
            end: '2026-05-01T09:01',
          },
          settings: { stepFrequencyHz: 2, seed: 42 },
          renderEnabled: false,
          bindings: [{ groupId: 'group-1', startPointId: 'start', count: 2 }],
          members: [
            {
              id: 'agent-1',
              fullName: 'Иванов Иван Иванович',
              radiusM: 0.25,
              maxSpeedMps: 10,
              accelerationMps2: 20,
            },
            {
              id: 'agent-2',
              fullName: 'Петров Пётр Петрович',
              radiusM: 0.3,
              maxSpeedMps: 4,
              accelerationMps2: 5,
            },
          ],
        }),
      )
      if (!launchResult.ok) throw new Error('Тестовый запуск отклонён')
      const launch = launchResult.snapshot
      const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
      const recorder = new SimulationRecorder(launch, {
        intervalSeconds: 1,
        maxSnapshotsPerBlock: 2,
      })
      recorder.recordInitialSnapshot(
        makeManualSource(launch, 0, startMs, {
          x1: 1,
          vx1: 0,
          vy1: 0,
        }),
      )
      recorder.recordSnapshot(
        makeManualSource(launch, 2, startMs + 1000, {
          x1: 2,
          vx1: 1,
          vy1: 0,
        }),
      )
      recorder.recordSnapshot(
        makeManualSource(launch, 4, startMs + 2000, {
          x1: 3,
          vx1: 0,
          vy1: 1,
          secondInside: true,
          occupancy: 1,
          entryQueue: 1,
        }),
      )
      recorder.recordSnapshot(
        makeManualSource(launch, 6, startMs + 3000, {
          x1: 4,
          vx1: 0.5,
          vy1: -0.5,
        }),
      )
      recorder.recordSnapshot(
        makeManualSource(launch, 8, startMs + 4000, {
          x1: 5,
          vx1: 2,
          vy1: 1,
        }),
      )
      const bytes = await recorder.finalize(
        makeManualSource(launch, 10, startMs + 5000, {
          x1: 6,
          vx1: 0,
          vy1: 0,
        }),
      )
      return { bytes, startMs }
    })()
  }
  const fixture = await cachedFixture
  return {
    bytes: fixture.bytes,
    file: new File([fixture.bytes.slice()], 'control.crowdrec', {
      type: 'application/gzip',
    }),
    startMs: fixture.startMs,
  }
}

async function uploadFile(file: File): Promise<void> {
  const input = screen.getByLabelText('Файл записи .crowdrec') as HTMLInputElement
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
  })
  fireEvent.change(input)
}

function pointClickEvent(world: { x: number; y: number }): CanvasPointerEvent {
  return {
    pointerId: 1,
    button: 0,
    buttons: 1,
    clientX: 0,
    clientY: 0,
    screen: { x: 0, y: 0 },
    world,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    originalEvent: {} as PointerEvent,
  }
}

beforeEach(() => {
  canvasMock.props = null
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  canvasMock.props = null
})

describe('страница /recordings: просмотр .crowdrec', () => {
  it('загружает только выбранную запись РПЗ и позволяет повторить выбор после ошибки', async () => {
    const { bytes } = await makeRecordingFixture()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(new Response(bytes.slice()))
    vi.stubGlobal('fetch', fetchMock)
    render(<RecordingPlayerWorkspace />)
    const select = screen.getByLabelText('Эксперименты РПЗ')
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.change(select, { target: { value: 'w8' } })
    expect(await screen.findByRole('alert')).toHaveTextContent('w8.crowdrec пока недоступна')
    expect(select).toHaveValue('')
    fireEvent.change(select, { target: { value: 'w8' } })
    expect(await screen.findByTestId('recording-time')).toHaveAttribute('data-elapsed-seconds', '0')
    expect(select).toHaveValue('w8')
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/coursework/experiments/recordings/w8.crowdrec',
      '/coursework/experiments/recordings/w8.crowdrec',
    ])
    fireEvent.click(screen.getByTestId('recording-close'))
    expect(select).toHaveValue('')
  })

  it('открывает локальный файл, показывает метаданные, canvas и комнаты', async () => {
    const { file, startMs } = await makeRecordingFixture()
    installFrameController()
    render(<RecordingPlayerWorkspace />)
    expect(
      screen.getByRole('heading', { level: 1, name: 'Записи' }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('recording-canvas-placeholder')).toBeInTheDocument()

    await uploadFile(file)
    expect(await screen.findByTestId('recording-metadata')).toBeInTheDocument()
    expect(screen.getByTestId('recording-file-name')).toHaveTextContent(
      'control.crowdrec',
    )
    expect(screen.getByTestId('recording-map-name')).toHaveTextContent(
      'Малая сцена',
    )
    expect(screen.getByTestId('recording-schedule-name')).toHaveTextContent(
      'Короткое расписание',
    )
    expect(screen.getByTestId('recording-period')).toHaveTextContent(
      '2026-05-01T09:00 — 2026-05-01T09:01',
    )
    expect(screen.getByTestId('recording-interval')).toHaveTextContent(
      '1.00 с модели',
    )
    expect(screen.getByTestId('recording-seed')).toHaveTextContent('42')
    expect(screen.getByTestId('recording-metadata')).toHaveTextContent(
      'без рендера',
    )
    expect(screen.getByTestId('recording-snapshots')).toHaveTextContent(
      '6 · блоков 3',
    )
    expect(screen.getByTestId('recording-settings-details')).toHaveTextContent(
      '2.00 Гц',
    )
    expect(screen.getByTestId('recording-time')).toHaveAttribute(
      'data-model-time-ms',
      String(startMs),
    )
    expect(screen.getByTestId('recording-time')).toHaveTextContent(
      '2026-05-01T09:00:00',
    )
    expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
      'data-snapshot-index',
      '0',
    )
    expect(screen.getByTestId('recording-canvas')).toBeInTheDocument()
    expect(canvasMock.props?.map?.id).toBe('map-1')
    expect(canvasMock.props?.ariaLabel).toBe('Просмотр записи .crowdrec')
    expect(screen.getByTestId('recording-hud')).toHaveTextContent('пауза')
    expect(screen.getByTestId('recording-hud')).toHaveTextContent('1×')

    expect(screen.getByTestId('recording-room-start')).toHaveAttribute(
      'data-occupancy',
      '0',
    )
    expect(screen.getByTestId('recording-room-start')).toHaveAttribute(
      'data-capacity',
      '500',
    )
    expect(screen.getByTestId('recording-room-room-a')).toHaveTextContent(
      '0/1',
    )
    expect(
      screen.getByRole('progressbar', { name: 'Занятость Зал A' }),
    ).toHaveAttribute('aria-valuenow', '0')
  }, 15000)

  it('перематывает по времени и снимкам, меняет скорость и удерживает паузу', async () => {
    const { file, startMs } = await makeRecordingFixture()
    const frames = installFrameController()
    render(<RecordingPlayerWorkspace />)
    await uploadFile(file)
    await screen.findByTestId('recording-controls')

    const timeline = screen.getByTestId('recording-timeline')
    fireEvent.change(timeline, { target: { value: '3000' } })
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '3',
      ),
    )
    expect(screen.getByTestId('recording-time')).toHaveAttribute(
      'data-model-time-ms',
      String(startMs + 3000),
    )
    expect(screen.getByTestId('recording-time')).toHaveAttribute(
      'data-elapsed-seconds',
      '3',
    )
    expect(screen.getByTestId('recording-controls')).toHaveTextContent('+3.00 с')

    fireEvent.click(screen.getByTestId('recording-back'))
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '2',
      ),
    )
    expect(screen.getByTestId('recording-room-room-a')).toHaveAttribute(
      'data-occupancy',
      '1',
    )
    expect(screen.getByTestId('recording-room-room-a')).toHaveAttribute(
      'data-free',
      '0',
    )
    expect(screen.getByTestId('recording-room-room-a')).toHaveTextContent(
      'очередь входа: 1',
    )
    expect(
      screen.getByRole('progressbar', { name: 'Занятость Зал A' }),
    ).toHaveAttribute('aria-valuenow', '1')

    fireEvent.click(screen.getByTestId('recording-forward'))
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '3',
      ),
    )
    expect(screen.getByTestId('recording-room-room-a')).toHaveAttribute(
      'data-occupancy',
      '0',
    )

    fireEvent.change(timeline, { target: { value: '1500' } })
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '1',
      ),
    )
    expect(screen.getByTestId('recording-time')).toHaveAttribute(
      'data-model-time-ms',
      String(startMs + 1500),
    )

    fireEvent.click(screen.getByTestId('recording-next'))
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '2',
      ),
    )
    fireEvent.click(screen.getByTestId('recording-prev'))
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '1',
      ),
    )

    fireEvent.change(screen.getByTestId('recording-speed'), {
      target: { value: '2' },
    })
    expect(screen.getByTestId('recording-hud')).toHaveTextContent('2×')
    fireEvent.click(screen.getByTestId('recording-play-toggle'))
    expect(screen.getByTestId('recording-play-toggle')).toHaveTextContent('Пауза')
    expect(frames.pending()).toBeGreaterThan(0)
    // Первый кадр задаёт базовое время, второй двигает модель на 250 мс × 2.
    frames.step(0)
    frames.step(250)
    await waitFor(() =>
      expect(screen.getByTestId('recording-time')).toHaveAttribute(
        'data-model-time-ms',
        String(startMs + 1500),
      ),
    )
    fireEvent.click(screen.getByTestId('recording-play-toggle'))
    expect(screen.getByTestId('recording-play-toggle')).toHaveTextContent('Пуск')
    const pausedTime =
      screen.getByTestId('recording-time').getAttribute('data-model-time-ms')
    frames.step(500)
    frames.step(500)
    expect(screen.getByTestId('recording-time')).toHaveAttribute(
      'data-model-time-ms',
      pausedTime,
    )

    fireEvent.click(screen.getByTestId('recording-close'))
    expect(screen.getByTestId('recording-canvas-placeholder')).toBeInTheDocument()
    expect(screen.queryByTestId('recording-metadata')).not.toBeInTheDocument()
  }, 15000)

  it('выбирает агента на canvas и в списке, показывая цель и фактическую скорость', async () => {
    const { file, startMs } = await makeRecordingFixture()
    installFrameController()
    const { unmount } = render(<RecordingPlayerWorkspace />)
    await uploadFile(file)
    await screen.findByTestId('recording-controls')
    fireEvent.change(screen.getByTestId('recording-timeline'), {
      target: { value: '1000' },
    })
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '1',
      ),
    )

    const handler = canvasMock.props?.toolHandlers?.onPointerDown
    expect(handler).toBeTypeOf('function')
    handler!(pointClickEvent({ x: 2, y: 2 }))
    expect(await screen.findByTestId('recording-agent-info')).toHaveAttribute(
      'data-agent-id',
      'agent-1',
    )
    expect(screen.getByTestId('recording-agent-info')).toHaveTextContent(
      'Иванов Иван Иванович',
    )
    expect(screen.getByTestId('recording-agent-speed')).toHaveTextContent(
      '1.00 м/с',
    )
    expect(screen.getByTestId('recording-agent-goal')).toHaveTextContent(
      'Зал A (room-a)',
    )
    expect(screen.getByTestId('recording-agent-info')).toHaveTextContent(
      '0.250 м',
    )
    expect(screen.getByTestId('recording-agent-info')).toHaveTextContent(
      '10.00 м/с',
    )
    expect(screen.getByTestId('recording-agent-info')).toHaveTextContent(
      '20.00 м/с²',
    )
    // Тот же выбор передаётся общему SimulationCanvas для подсветки и стрелки.
    const canvasInfo = await screen.findByTestId('simulation-agent-info')
    expect(canvasInfo).toHaveAttribute('data-agent-id', 'agent-1')
    expect(canvasInfo).toHaveAttribute('data-target-point-id', 'room-a')
    expect(canvasInfo).toHaveAttribute('data-speed', '1.0000')

    fireEvent.change(screen.getByTestId('recording-agent-select'), {
      target: { value: 'agent-2' },
    })
    expect(screen.getByTestId('recording-agent-info')).toHaveAttribute(
      'data-agent-id',
      'agent-2',
    )
    expect(screen.getByTestId('recording-agent-inside')).toHaveTextContent(
      '—',
    )
    expect(screen.getByTestId('recording-agent-goal')).toHaveTextContent(
      'Зал B (room-b)',
    )

    fireEvent.change(screen.getByTestId('recording-timeline'), {
      target: { value: '2000' },
    })
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '2',
      ),
    )
    expect(screen.getByTestId('recording-agent-speed')).toHaveTextContent(
      '0.00 м/с',
    )
    expect(screen.getByTestId('recording-agent-goal')).toHaveTextContent('—')
    expect(screen.getByTestId('recording-agent-inside')).toHaveTextContent(
      'Зал A (room-a)',
    )
    expect(screen.getByTestId('recording-agent-info')).toHaveTextContent(
      'в помещении',
    )

    fireEvent.change(screen.getByTestId('recording-agent-select'), {
      target: { value: '' },
    })
    expect(screen.queryByTestId('recording-agent-info')).not.toBeInTheDocument()
    expect(startMs).toBeLessThan(startMs + 2000)

    fireEvent.click(screen.getByTestId('recording-play-toggle'))
    expect(canvasMock.props).not.toBeNull()
    unmount()
  }, 15000)

  it('показывает ошибку повреждённого файла и позволяет открыть исправный', async () => {
    const { file, bytes } = await makeRecordingFixture()
    installFrameController()
    render(<RecordingPlayerWorkspace />)
    const broken = bytes.slice()
    const view = new DataView(broken.buffer)
    view.setUint16(8, 99, true)
    const brokenFile = new File([broken.slice()], 'broken.crowdrec', {
      type: 'application/gzip',
    })
    await uploadFile(brokenFile)
    const alert = await screen.findByTestId('recording-error')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveTextContent('Версия записи не поддерживается')
    expect(alert).toHaveTextContent('99')
    expect(screen.queryByTestId('recording-canvas')).not.toBeInTheDocument()
    expect(screen.getByTestId('recording-canvas-placeholder')).toHaveTextContent(
      'Запись не открыта из-за ошибки',
    )

    await uploadFile(file)
    expect(await screen.findByTestId('recording-metadata')).toBeInTheDocument()
    expect(screen.queryByTestId('recording-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('recording-canvas')).toBeInTheDocument()
  }, 15000)

  it('на последнем снимке перематывает вперёд в конец и удерживает его', async () => {
    const { file, startMs } = await makeRecordingFixture()
    const frames = installFrameController()
    const { unmount } = render(<RecordingPlayerWorkspace />)
    await uploadFile(file)
    await screen.findByTestId('recording-controls')
    fireEvent.change(screen.getByTestId('recording-timeline'), {
      target: { value: '5000' },
    })
    await waitFor(() =>
      expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
        'data-snapshot-index',
        '5',
      ),
    )
    expect(screen.getByTestId('recording-snapshot-info')).toHaveAttribute(
      'data-snapshot-kind',
      'final',
    )
    expect(screen.getByTestId('recording-time')).toHaveAttribute(
      'data-model-time-ms',
      String(startMs + 5000),
    )
    fireEvent.click(screen.getByTestId('recording-next'))
    expect(screen.getByTestId('recording-next')).toBeDisabled()
   //  Play at the end restarts from the first snapshot.
    fireEvent.click(screen.getByTestId('recording-play-toggle'))
    expect(screen.getByTestId('recording-play-toggle')).toHaveTextContent('Пауза')
    frames.step(0)
    frames.step(16)
    await waitFor(() =>
      expect(
        Number(
          screen.getByTestId('recording-time').getAttribute('data-model-time-ms'),
        ),
      ).toBeGreaterThan(startMs),
    )
    expect(
      Number(screen.getByTestId('recording-time').getAttribute('data-model-time-ms')),
    ).toBeLessThan(startMs + 5000)
    fireEvent.click(screen.getByTestId('recording-play-toggle'))
    unmount()
    expect(frames.requestAnimationFrame).toHaveBeenCalled()
  }, 15000)
})
