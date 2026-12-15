import 'fake-indexeddb/auto'
import { StrictMode } from 'react'
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SimulationController,
  type SimulationWorkerLike,
} from '@/engine/worker'
import {
  SimulationWorkerRuntime,
  type SimulationWorkerTimer,
} from '@/engine/worker'
import { clearFlowFieldViews } from '@/engine/flow-field-view'
import {
  createMapDocument,
  createScheduleDocument,
  serializeExchangeDocument,
} from '@/models/documents'
import type { MapEntity } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'
import { worldToScreen } from '@/renderer/camera'
import { routeTree } from '@/routeTree.gen'
import { SimulationPage } from '@/routes/simulation'
import {
  GROUP_ID,
  MAP_ID,
  ROOM_POINT_ID,
  SCHEDULE_ID,
  START_POINT_ID,
  makeGroup,
  makeMap,
  makeSchedule,
} from '@/test/fixtures'
import { getDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'

configure({ asyncUtilTimeout: 8000 })

class ManualTimer implements SimulationWorkerTimer {
  private nowMs = 0
  private nextId = 1
  private tasks = new Map<
    number,
    { readonly dueMs: number; readonly callback: () => void }
  >()

  setTimeout(
    callback: () => void,
    delayMs: number,
  ): ReturnType<typeof setTimeout> {
    const id = this.nextId
    this.nextId += 1
    this.tasks.set(id, { dueMs: this.nowMs + Math.max(0, delayMs), callback })
    return id as unknown as ReturnType<typeof setTimeout>
  }

  clearTimeout(handle: ReturnType<typeof setTimeout>): void {
    this.tasks.delete(handle as unknown as number)
  }

  now(): number {
    return this.nowMs
  }

  runNextDueTask(): boolean {
    let selectedId: number | null = null
    let selected:
      | { readonly dueMs: number; readonly callback: () => void }
      | null = null
    for (const [id, task] of this.tasks) {
      if (task.dueMs > this.nowMs + 1e-9) continue
      if (
        !selected ||
        task.dueMs < selected.dueMs - 1e-12 ||
        (Math.abs(task.dueMs - selected.dueMs) <= 1e-12 &&
          id < (selectedId ?? Number.POSITIVE_INFINITY))
      ) {
        selected = task
        selectedId = id
      }
    }
    if (!selected || selectedId === null) return false
    this.tasks.delete(selectedId)
    this.nowMs = Math.max(this.nowMs, selected.dueMs)
    selected.callback()
    return true
  }

  advance(ms: number): void {
    const target = this.nowMs + Math.max(0, ms)
    let guard = 0
    for (;;) {
      let selectedId: number | null = null
      let selected:
        | { readonly dueMs: number; readonly callback: () => void }
        | null = null
      for (const [id, task] of this.tasks) {
        if (task.dueMs > target + 1e-9) continue
        if (
          !selected ||
          task.dueMs < selected.dueMs - 1e-12 ||
          (Math.abs(task.dueMs - selected.dueMs) <= 1e-12 &&
            id < (selectedId ?? Number.POSITIVE_INFINITY))
        ) {
          selected = task
          selectedId = id
        }
      }
      if (!selected || selectedId === null) break
      this.tasks.delete(selectedId)
      this.nowMs = Math.max(this.nowMs, selected.dueMs)
      selected.callback()
      guard += 1
      if (guard > 1_000_000) throw new Error('Слишком много задач таймера')
    }
    this.nowMs = target
  }
}

class InProcessWorker implements SimulationWorkerLike {
  readonly posted: unknown[] = []
  readonly timer = new ManualTimer()
  readonly runtime: SimulationWorkerRuntime
  terminated = false
  private messageListeners = new Set<(event: MessageEvent) => void>()
  private errorListeners = new Set<(event: ErrorEvent) => void>()

  constructor(options: { readonly flowFieldSnapshotBudgetBytes?: number } = {}) {
    this.runtime = new SimulationWorkerRuntime({
      postMessage: (message, transferables) => {
        const cloned =
          transferables && transferables.length > 0
            ? structuredClone(message, {
                transfer: transferables as Transferable[],
              })
            : structuredClone(message)
        queueMicrotask(() => {
          if (this.terminated) return
          for (const listener of this.messageListeners) {
            listener({ data: cloned } as MessageEvent)
          }
        })
      },
      options: {
        timer: this.timer,
        maxInFlightSnapshots: 100,
        snapshotIntervalMs: 0,
        maxPreparationStepsPerSlice: 64,
        maxStepsPerSlice: 1,
        ...(options.flowFieldSnapshotBudgetBytes !== undefined
          ? { flowFieldSnapshotBudgetBytes: options.flowFieldSnapshotBudgetBytes }
          : {}),
      },
    })
  }

  postMessage(message: unknown): void {
    this.posted.push(message)
    const cloned = structuredClone(message)
    queueMicrotask(() => {
      if (this.terminated) return
      this.runtime.handleMessage(cloned)
    })
  }

  terminate(): void {
    this.terminated = true
    this.runtime.dispose()
  }

  addEventListener(
    type: 'message',
    listener: (event: MessageEvent) => void,
  ): void
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void
  addEventListener(
    type: 'message' | 'error',
    listener: ((event: MessageEvent) => void) | ((event: ErrorEvent) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.add(listener as (event: MessageEvent) => void)
    } else {
      this.errorListeners.add(listener as (event: ErrorEvent) => void)
    }
  }

  emitError(message: string): void {
    for (const listener of this.errorListeners) {
      listener({ message } as ErrorEvent)
    }
  }
}

const originalUrlDescriptors = {
  createObjectURL: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
  revokeObjectURL: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
}

function restoreUrlDescriptors(): void {
  for (const key of ['createObjectURL', 'revokeObjectURL'] as const) {
    const descriptor = originalUrlDescriptors[key]
    if (descriptor) Object.defineProperty(URL, key, descriptor)
    else delete (URL as unknown as Record<string, unknown>)[key]
  }
}

function installDownloadStub(): {
  readonly blobs: Blob[]
  readonly anchors: HTMLAnchorElement[]
} {
  const blobs: Blob[] = []
  const anchors: HTMLAnchorElement[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
    function (this: HTMLAnchorElement) {
      anchors.push(this)
    },
  )
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn((blob: Blob) => {
      blobs.push(blob)
      return `blob:test-${blobs.length}`
    }),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  })
  return { blobs, anchors }
}

function installCanvasLayout(
  width = 800,
  height = 600,
): () => void {
  const originalRect = HTMLElement.prototype.getBoundingClientRect
  const originalWidth = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientWidth',
  )
  const originalHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'clientHeight',
  )
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('role') === 'application' ? width : 0
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute('role') === 'application' ? height : 0
    },
  })
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.getAttribute('role') === 'application') {
      return {
        left: 0,
        top: 0,
        x: 0,
        y: 0,
        width,
        height,
        right: width,
        bottom: height,
        toJSON: () => ({}),
      } as DOMRect
    }
    return originalRect.call(this)
  }
  return () => {
    HTMLElement.prototype.getBoundingClientRect = originalRect
    if (originalWidth) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalWidth)
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
    }
    if (originalHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight)
    } else {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight
    }
  }
}

function dragOnCanvas(
  from: { x: number; y: number },
  to: { x: number; y: number },
): void {
  const host = screen.getByRole('application')
  const viewport = { cssWidth: 800, cssHeight: 600, dpr: 1 }
  const camera = { center: { x: 50, y: 50 }, zoom: 5.36 }
  const start = worldToScreen(from, camera, viewport)
  const end = worldToScreen(to, camera, viewport)
  const pointer = (
    type: string,
    point: { x: number; y: number },
    buttons: number,
  ): PointerEvent =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons,
      clientX: point.x,
      clientY: point.y,
    })
  host.dispatchEvent(pointer('pointerdown', start, 1))
  host.dispatchEvent(pointer('pointermove', end, 1))
  host.dispatchEvent(pointer('pointerup', end, 0))
}

function clickCanvasAt(world: { x: number; y: number }): void {
  const host = screen.getByRole('application')
  const viewport = { cssWidth: 800, cssHeight: 600, dpr: 1 }
  const camera = { center: { x: 50, y: 50 }, zoom: 5.36 }
  const point = worldToScreen(world, camera, viewport)
  const pointer = (
    type: string,
    buttons: number,
  ): PointerEvent =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      buttons,
      clientX: point.x,
      clientY: point.y,
    })
  act(() => {
    host.dispatchEvent(pointer('pointerdown', 1))
    host.dispatchEvent(pointer('pointerup', 0))
  })
}

let trackedWorkers: InProcessWorker[] = []

function createTestControllerFactory(): () => SimulationController {
  return () => {
    const worker = new InProcessWorker()
    trackedWorkers.push(worker)
    return new SimulationController({ worker })
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 16; index += 1) await Promise.resolve()
}

async function advanceTimer(worker: InProcessWorker, ms: number): Promise<void> {
  await act(async () => {
    worker.timer.advance(ms)
    await flushMicrotasks()
  })
}

function makeTestSchedule(
  overrides: Partial<ScheduleEntity> = {},
): ScheduleEntity {
  return makeSchedule({
    id: SCHEDULE_ID,
    name: 'Утренний заезд',
    mapId: MAP_ID,
    groupId: GROUP_ID,
    startPointId: START_POINT_ID,
    experiment: {
      start: '2026-05-01T08:00',
      end: '2026-05-01T08:02',
    },
    records: [
      {
        id: 'record-1',
        groupId: GROUP_ID,
        destinationPointId: ROOM_POINT_ID,
        interval: { start: '08:00', end: '08:01' },
        rule: { kind: 'date', date: '2026-05-01' },
      },
    ],
    ...overrides,
  })
}

async function seedData(): Promise<{
  repo: LocalRepository
  map: MapEntity
  schedule: ScheduleEntity
}> {
  const repo = new LocalRepository(getDatabase())
  const map = makeMap()
  const schedule = makeTestSchedule()
  await repo.saveMap(map)
  await repo.saveGroup(makeGroup())
  await repo.saveSchedule(schedule)
  return { repo, map, schedule }
}

async function waitForMapOptions(): Promise<HTMLSelectElement> {
  const select = screen.getByLabelText('Сохранённые карты') as HTMLSelectElement
  await waitFor(() =>
    expect(Array.from(select.options).some((option) => option.value === MAP_ID)).toBe(
      true,
    ),
  )
  return select
}

async function chooseMapAndSchedule(
  mapId = MAP_ID,
  scheduleId = SCHEDULE_ID,
): Promise<void> {
  const mapSelect = await waitForMapOptions()
  fireEvent.change(mapSelect, { target: { value: mapId } })
  const scheduleSelect = screen.getByLabelText(
    'Сохранённые расписания',
  ) as HTMLSelectElement
  await waitFor(() =>
    expect(
      Array.from(scheduleSelect.options).some(
        (option) => option.value === scheduleId,
      ),
    ).toBe(true),
  )
  fireEvent.change(scheduleSelect, { target: { value: scheduleId } })
  await waitFor(() => expect(screen.getByLabelText('Начало запуска')).toHaveValue('2026-05-01T08:00'))
}

async function uploadJsonFile(
  label: string,
  fileName: string,
  json: string,
): Promise<void> {
  const input = screen.getByLabelText(label) as HTMLInputElement
  const file = new File([json], fileName, { type: 'application/json' })
  Object.defineProperty(input, 'files', {
    value: [file],
    configurable: true,
  })
  fireEvent.change(input)
}

beforeEach(async () => {
  await getDatabase().maps.clear()
  await getDatabase().groups.clear()
  await getDatabase().schedules.clear()
})

afterEach(async () => {
  // Даём Radix/ModalDialog завершить восстановление фокуса до закрытия jsdom.
  await new Promise((resolve) => setTimeout(resolve, 30))
  cleanup()
  restoreUrlDescriptors()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const worker of trackedWorkers) worker.terminate()
  trackedWorkers = []
  await getDatabase().maps.clear()
  await getDatabase().groups.clear()
  await getDatabase().schedules.clear()
})

describe('страница /simulation', () => {
  it('импортирует JSON карты и расписания, показывает недостающие группы и не отправляет запуск в Worker', async () => {
    render(<SimulationPage createController={createTestControllerFactory()} />)
    expect(
      screen.getByRole('heading', { level: 1, name: 'Симуляция' }),
    ).toBeInTheDocument()

    const map = makeMap()
    await uploadJsonFile(
      'Файл JSON карты',
      'map.json',
      serializeExchangeDocument(createMapDocument(map)),
    )
    await waitFor(() =>
      expect(screen.getByLabelText('Сохранённые карты')).toHaveValue(MAP_ID),
    )

    const schedule = makeTestSchedule({ id: 'schedule-import' })
    await uploadJsonFile(
      'Файл JSON расписания',
      'schedule.json',
      serializeExchangeDocument(createScheduleDocument(schedule)),
    )
    await waitFor(() =>
      expect(screen.getByLabelText('Сохранённые расписания')).toHaveValue(
        'schedule-import',
      ),
    )
    expect(screen.getByLabelText('Начало запуска')).toHaveValue(
      '2026-05-01T08:00',
    )
    expect(screen.getByLabelText('Конец запуска')).toHaveValue(
      '2026-05-01T08:02',
    )

    const missing = screen.getByTestId('missing-groups')
    expect(missing).toHaveTextContent(GROUP_ID)
    const link = within(missing).getByRole('link', {
      name: 'Перейти к группам',
    })
    expect(link).toHaveAttribute('href', '/groups')
    expect(screen.getByTestId('simulation-launch-button')).toBeDisabled()
    expect(
      trackedWorkers.some((worker) =>
        worker.posted.some(
          (message) =>
            typeof message === 'object' &&
            message !== null &&
            'kind' in message &&
            message.kind === 'launch',
        ),
      ),
    ).toBe(false)

    const repo = new LocalRepository(getDatabase())
    await act(async () => {
      await repo.saveGroup(makeGroup())
    })
    fireEvent.click(screen.getByRole('button', { name: 'Обновить данные' }))
    await waitFor(() =>
      expect(screen.queryByTestId('missing-groups')).toBeNull(),
    )
    expect(screen.getByTestId('simulation-launch-button')).toBeEnabled()

    fireEvent.click(screen.getByTestId('simulation-launch-button'))
    await waitFor(() =>
      expect(
        trackedWorkers[0]?.posted.some(
          (message) =>
            typeof message === 'object' &&
            message !== null &&
            'kind' in message &&
            message.kind === 'launch',
        ),
      ).toBe(true),
    )
    const launchMessage = trackedWorkers[0]!.posted.find(
      (message): message is { kind: 'launch'; input: Record<string, unknown> } =>
        typeof message === 'object' &&
        message !== null &&
        'kind' in message &&
        message.kind === 'launch',
    )!
    const launchInput = launchMessage.input as {
      map: { id: string }
      schedule: { id: string }
      period: { start: string; end: string }
      renderEnabled: boolean
      settings: Record<string, unknown>
    }
    expect(launchInput.map.id).toBe(MAP_ID)
    expect(launchInput.schedule.id).toBe('schedule-import')
    expect(launchInput.period).toEqual({
      start: '2026-05-01T08:00',
      end: '2026-05-01T08:02',
    })
    expect(launchInput.renderEnabled).toBe(true)
    expect(launchInput.settings).toMatchObject({
      seed: 0,
      stepFrequencyHz: 30,
      cellSizeM: 0.2,
      neighborRadiusM: 2,
      neighborAngleDeg: 30,
      followWeight: 1,
      separationWeight: 1,
      overlapToleranceM: 0.02,
      collisionIterations: 3,
      pathTimeMargin: 1.2,
    })
  }, 30000)

  it('фильтрует расписания по карте, управляет паузой, скоростью и сбросом с повторным выбором настроек', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(makeTestSchedule())
    await repo.saveMap({ ...makeMap({ id: 'map-2' }), name: 'Другой этаж' })
    await repo.saveSchedule(
      makeTestSchedule({ id: 'schedule-other', name: 'Чужое расписание', mapId: 'map-2' }),
    )

    render(<SimulationPage createController={createTestControllerFactory()} />)
    const mapSelect = await waitForMapOptions()
    await waitFor(() =>
      expect(
        Array.from(mapSelect.options).some((option) => option.value === 'map-2'),
      ).toBe(true),
    )
    fireEvent.change(mapSelect, { target: { value: MAP_ID } })
    const scheduleSelect = screen.getByLabelText(
      'Сохранённые расписания',
    ) as HTMLSelectElement
    await waitFor(() =>
      expect(
        Array.from(scheduleSelect.options).some(
          (option) => option.value === SCHEDULE_ID,
        ),
      ).toBe(true),
    )
    const values = Array.from(scheduleSelect.options).map((option) => option.value)
    expect(values).toContain(SCHEDULE_ID)
    expect(values).not.toContain('schedule-other')
    fireEvent.change(scheduleSelect, { target: { value: SCHEDULE_ID } })

    await waitFor(() =>
      expect(screen.getByLabelText('Начало запуска')).toHaveValue(
        '2026-05-01T08:00',
      ),
    )
    expect(screen.getByLabelText('Seed')).toHaveValue(0)
    expect(screen.getByLabelText('Частота шагов, Гц')).toHaveValue(30)
    expect(screen.getByLabelText('Размер ячейки, м')).toHaveValue(0.2)
    expect(screen.getByLabelText('Радиус согласования, м')).toHaveValue(2)
    expect(screen.getByLabelText('Угол согласования, °')).toHaveValue(30)
    expect(screen.getByLabelText('Вес следования')).toHaveValue(1)
    expect(screen.getByLabelText('Вес разделения')).toHaveValue(1)
    expect(screen.getByLabelText('Допуск пересечения, м')).toHaveValue(0.02)
    expect(screen.getByLabelText('Число итераций')).toHaveValue(3)
    expect(screen.getByLabelText('Запас времени пути')).toHaveValue(1.2)

    fireEvent.change(screen.getByLabelText('Seed'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Частота шагов, Гц'), {
      target: { value: '1' },
    })
    fireEvent.change(screen.getByLabelText('Конец запуска'), {
      target: { value: '2026-05-01T08:03' },
    })
    fireEvent.change(screen.getByLabelText('Запас времени пути'), {
      target: { value: '2.5' },
    })
    expect(
      screen.getByRole('button', { name: 'Запустить' }),
    ).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Запустить' }))

    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'preparing',
      ),
    )
    const worker = trackedWorkers[0]!
    expect(
      worker.posted.some(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          'kind' in message &&
          message.kind === 'launch',
      ),
    ).toBe(true)
    const launchMessage = worker.posted.find(
      (message): message is { kind: 'launch'; input: { settings: Record<string, unknown>; period: { start: string; end: string } } } =>
        typeof message === 'object' &&
        message !== null &&
        'kind' in message &&
        message.kind === 'launch',
    )!
    expect(launchMessage.input.period.end).toBe('2026-05-01T08:03')
    expect(launchMessage.input.settings).toMatchObject({
      seed: 3,
      stepFrequencyHz: 1,
      pathTimeMargin: 2.5,
    })
    expect((await repo.getSchedule(SCHEDULE_ID))?.experiment.end).toBe(
      '2026-05-01T08:02',
    )
    expect((await repo.getSchedule(SCHEDULE_ID))?.settings.pathTimeMargin).toBe(
      1.2,
    )

    expect(screen.getByLabelText('Сохранённые карты')).toBeDisabled()
    expect(screen.getByLabelText('Seed')).toBeDisabled()
    expect(screen.getByTestId('simulation-import-map-button')).toBeDisabled()
    expect(screen.getByTestId('simulation-cancel-button')).toBeInTheDocument()

    await advanceTimer(worker, 0)
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'running',
      ),
    )
    expect(screen.getByTestId('simulation-applied')).toHaveTextContent('Seed: 3')
    expect(screen.getByTestId('simulation-applied')).toHaveTextContent(
      'запас пути 2.5',
    )

    await advanceTimer(worker, 1000)
    await waitFor(() =>
      expect(screen.getByTestId('simulation-time')).toHaveAttribute(
        'data-step',
        '1',
      ),
    )

    fireEvent.click(screen.getByTestId('simulation-pause-button'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'paused',
      ),
    )
    const pausedTime = screen.getByTestId('simulation-time').getAttribute(
      'data-model-time-ms',
    )
    const pausedStep = screen.getByTestId('simulation-time').getAttribute(
      'data-step',
    )
    await advanceTimer(worker, 5000)
    expect(
      screen.getByTestId('simulation-time').getAttribute('data-model-time-ms'),
    ).toBe(pausedTime)
    expect(
      screen.getByTestId('simulation-time').getAttribute('data-step'),
    ).toBe(pausedStep)

    fireEvent.click(screen.getByTestId('simulation-resume-button'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'running',
      ),
    )
    await advanceTimer(worker, 1000)
    await waitFor(() =>
      expect(
        Number(screen.getByTestId('simulation-time').getAttribute('data-step')),
      ).toBeGreaterThan(Number(pausedStep)),
    )
    expect(
      Number(screen.getByTestId('simulation-time').getAttribute('data-step')),
    ).not.toBe(0)

    const speedButtons = within(
      screen.getByRole('group', { name: 'Скорость расчёта' }),
    ).getAllByRole('button')
    expect(speedButtons.map((button) => button.textContent)).toEqual([
      '0,25×',
      '0,5×',
      '1×',
      '2×',
      '5×',
      '10×',
      '30×',
      '60×',
    ])
    fireEvent.click(screen.getByRole('button', { name: '2×' }))
    await waitFor(() =>
      expect(
        worker.posted.some(
          (message) =>
            typeof message === 'object' &&
            message !== null &&
            'kind' in message &&
            message.kind === 'setSpeed' &&
            'speed' in message &&
            message.speed === 2,
        ),
      ).toBe(true),
    )
    expect(screen.getByRole('button', { name: '2×' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    fireEvent.click(screen.getByTestId('simulation-pause-button'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'paused',
      ),
    )
    const beforeCancel = screen
      .getByTestId('simulation-time')
      .getAttribute('data-model-time-ms')
    fireEvent.click(screen.getByTestId('simulation-reset-button'))
    const resetDialog = screen.getByTestId('reset-confirm-dialog')
    expect(screen.getByTestId('simulation-background')).toHaveAttribute('inert')
    const unloadActive = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadActive)
    expect(unloadActive.defaultPrevented).toBe(true)
    expect(
      within(resetDialog).getByText(/Перед сбросом можно скачать реальную запись/),
    ).toBeInTheDocument()
    fireEvent.click(within(resetDialog).getByRole('button', { name: 'Отмена' }))
    await waitFor(() =>
      expect(screen.queryByTestId('reset-confirm-dialog')).toBeNull(),
    )
    expect(screen.getByTestId('simulation-status')).toHaveAttribute(
      'data-status',
      'paused',
    )
    expect(
      screen.getByTestId('simulation-time').getAttribute('data-model-time-ms'),
    ).toBe(beforeCancel)

    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {})
    const createObjectUrl = vi.fn(() => 'blob:simulation-setup')
    const revokeObjectUrl = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectUrl,
      configurable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectUrl,
      configurable: true,
    })

    fireEvent.click(screen.getByTestId('simulation-reset-button'))
    const saveDialog = screen.getByTestId('reset-confirm-dialog')
    fireEvent.click(
      within(saveDialog).getByRole('button', {
        name: 'Сохранить запись .crowdrec',
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('reset-save-status')).toHaveTextContent(
        'recording-schedule-1.crowdrec',
      ),
    )
    expect(createObjectUrl).toHaveBeenCalled()
    expect(anchorClick).toHaveBeenCalled()
    expect(screen.getByTestId('reset-confirm-dialog')).toBeInTheDocument()

    fireEvent.click(within(saveDialog).getByRole('button', { name: 'Сбросить' }))
    await waitFor(() =>
      expect(screen.queryByTestId('reset-confirm-dialog')).toBeNull(),
    )
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'idle',
      ),
    )
    expect(screen.getByLabelText('Сохранённые карты')).toBeEnabled()
    expect(screen.getByLabelText('Seed')).toBeEnabled()
    const unloadIdle = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadIdle)
    expect(unloadIdle.defaultPrevented).toBe(false)

    fireEvent.change(screen.getByLabelText('Seed'), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'Запустить' }))
    await waitFor(() => {
      const launches = worker.posted.filter(
        (message): message is { kind: 'launch'; input: { settings: { seed: number } } } =>
          typeof message === 'object' &&
          message !== null &&
          'kind' in message &&
          message.kind === 'launch',
      )
      expect(launches.at(-1)?.input.settings.seed).toBe(7)
    })
    expect(screen.getByTestId('simulation-status')).toHaveAttribute(
      'data-status',
      'preparing',
    )
  }, 40000)

  it('проверяет период и параметры до запуска и рассчитывает без отрисовки до конца периода', async () => {
    await seedData()
    render(<SimulationPage createController={createTestControllerFactory()} />)
    await chooseMapAndSchedule()
    fireEvent.change(screen.getByLabelText('Частота шагов, Гц'), {
      target: { value: '1' },
    })

    fireEvent.change(screen.getByLabelText('Конец запуска'), {
      target: { value: '2026-05-01T07:59' },
    })
    await waitFor(() =>
      expect(screen.getByTestId('simulation-launch-button')).toBeDisabled(),
    )
    expect(screen.getByLabelText('Конец запуска')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    fireEvent.change(screen.getByLabelText('Размер ячейки, м'), {
      target: { value: '0' },
    })
    await waitFor(() =>
      expect(
        screen.getByText('Размер ячейки, м').closest('label'),
      ).toHaveTextContent('Too small'),
    )
    fireEvent.change(screen.getByLabelText('Конец запуска'), {
      target: { value: '2026-05-01T08:02' },
    })
    fireEvent.change(screen.getByLabelText('Размер ячейки, м'), {
      target: { value: '0.2' },
    })
    await waitFor(() =>
      expect(screen.getByTestId('simulation-launch-button')).toBeEnabled(),
    )

    fireEvent.click(
      screen.getByLabelText('Максимально быстрый расчёт без отрисовки'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Запустить' }))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'preparing',
      ),
    )
    const worker = trackedWorkers[0]!
    const launchMessage = worker.posted.find(
      (message): message is { kind: 'launch'; input: { renderEnabled: boolean } } =>
        typeof message === 'object' &&
        message !== null &&
        'kind' in message &&
        message.kind === 'launch',
    )!
    expect(launchMessage.input.renderEnabled).toBe(false)
    expect(screen.getByTestId('simulation-no-render')).toBeInTheDocument()
    expect(screen.queryByTestId('simulation-canvas')).toBeNull()
    expect(screen.getByTestId('simulation-mode')).toHaveTextContent(
      'максимально быстро без отрисовки',
    )
    expect(
      worker.posted.some(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          'kind' in message &&
          message.kind === 'setSpeed',
      ),
    ).toBe(false)
    expect(screen.getByTestId('simulation-max-fast-note')).toHaveTextContent(
      'без ограничения скорости',
    )
    expect(screen.getByRole('button', { name: '60×' })).toBeDisabled()

    let guard = 0
    while (
      screen.getByTestId('simulation-status').getAttribute('data-status') !==
        'running' &&
      guard < 200
    ) {
      const ran = await act(async () => {
        const result = worker.timer.runNextDueTask()
        await flushMicrotasks()
        return result
      })
      if (!ran) break
      guard += 1
    }
    expect(screen.getByTestId('simulation-status')).toHaveAttribute(
      'data-status',
      'running',
    )
    await act(async () => {
      worker.timer.runNextDueTask()
      await flushMicrotasks()
    })
    fireEvent.click(screen.getByTestId('simulation-pause-button'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'paused',
      ),
    )
    await waitFor(() =>
      expect(
        Number(
          screen.getByTestId('simulation-time').getAttribute('data-step'),
        ),
      ).toBeGreaterThan(0),
    )
    expect(screen.queryByTestId('simulation-canvas')).toBeNull()
    const pausedStep = screen
      .getByTestId('simulation-time')
      .getAttribute('data-step')
    await advanceTimer(worker, 1000)
    expect(screen.getByTestId('simulation-time')).toHaveAttribute(
      'data-step',
      pausedStep ?? '',
    )
    expect(screen.getByTestId('simulation-paused-snapshot')).toHaveTextContent(
      'Снимок на паузе доступен',
    )
    fireEvent.click(screen.getByTestId('simulation-toggle-paused-snapshot'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-canvas')).toBeInTheDocument(),
    )
    expect(screen.queryByTestId('simulation-no-render')).toBeNull()
    fireEvent.click(screen.getByTestId('simulation-toggle-paused-snapshot'))
    await waitFor(() =>
      expect(screen.queryByTestId('simulation-canvas')).toBeNull(),
    )
    expect(screen.getByTestId('simulation-no-render')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('simulation-resume-button'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'running',
      ),
    )
    await advanceTimer(worker, 0)
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'completed',
      ),
    )
    expect(screen.getByTestId('simulation-time')).toHaveAttribute(
      'data-step',
      '120',
    )
    expect(screen.getByTestId('simulation-unreachable')).toHaveAttribute(
      'data-unreachable-agents',
      '0',
    )
    expect(screen.getByTestId('simulation-unreachable')).toHaveAttribute(
      'data-unreachable-goals',
      '0',
    )

    const completedDownload = installDownloadStub()
    expect(screen.getByTestId('simulation-analytics-export')).toBeEnabled()
    expect(screen.getByTestId('simulation-research-export')).toBeEnabled()
    fireEvent.click(screen.getByTestId('simulation-recording-download'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-notice')).toHaveTextContent(
        'recording-schedule-1.crowdrec',
      ),
    )
    expect(completedDownload.blobs.length).toBeGreaterThan(0)
    expect(completedDownload.blobs[0]!.size).toBeGreaterThan(0)
    expect(completedDownload.anchors.at(-1)?.download).toBe(
      'recording-schedule-1.crowdrec',
    )
  }, 40000)

  it('создаёт зоны, экспортирует аналитику, правит зону на паузе с подтверждением и сохраняет остальные метрики', async () => {
    const restoreLayout = installCanvasLayout(800, 600)
    try {
      await seedData()
      render(<SimulationPage createController={createTestControllerFactory()} />)
      await chooseMapAndSchedule()
      await waitFor(() =>
        expect(screen.getByTestId('zone-rect-layer')).toBeInTheDocument(),
      )

      fireEvent.click(screen.getByTestId('zones-mode-create'))
      dragOnCanvas({ x: 0, y: 0 }, { x: 10, y: 10 })
      await waitFor(() =>
        expect(screen.getByTestId('zone-list-item-zone-1')).toHaveAttribute(
          'aria-pressed',
          'true',
        ),
      )
      expect(screen.getByTestId('zone-width-input')).toHaveValue('10')

      fireEvent.click(screen.getByTestId('zones-mode-create'))
      dragOnCanvas({ x: 2, y: 2 }, { x: 8, y: 8 })
      await waitFor(() =>
        expect(screen.getByTestId('zone-list-item-zone-2')).toHaveAttribute(
          'aria-pressed',
          'true',
        ),
      )

      fireEvent.change(screen.getByLabelText('Частота шагов, Гц'), {
        target: { value: '1' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Запустить' }))
      await waitFor(() =>
        expect(screen.getByTestId('simulation-status')).toHaveAttribute(
          'data-status',
          'preparing',
        ),
      )
      const worker = trackedWorkers[0]!
      const launchMessage = worker.posted.find(
        (
          message,
        ): message is {
          kind: 'launch'
          input: { zones: unknown[]; recordingIntervalSeconds: number }
        } =>
          typeof message === 'object' &&
          message !== null &&
          'kind' in message &&
          message.kind === 'launch',
      )!
      expect(launchMessage.input.zones).toHaveLength(2)
      expect(launchMessage.input.recordingIntervalSeconds).toBe(1)

      await advanceTimer(worker, 0)
      await waitFor(() =>
        expect(screen.getByTestId('simulation-status')).toHaveAttribute(
          'data-status',
          'running',
        ),
      )
      await advanceTimer(worker, 1000)
      await waitFor(() =>
        expect(screen.getByTestId('simulation-time')).toHaveAttribute(
          'data-step',
          '1',
        ),
      )
      fireEvent.click(screen.getByTestId('simulation-pause-button'))
      await waitFor(() =>
        expect(screen.getByTestId('simulation-status')).toHaveAttribute(
          'data-status',
          'paused',
        ),
      )
      await waitFor(() =>
        expect(screen.getByTestId('zones-panel')).toHaveAttribute(
          'data-phase',
          'paused',
        ),
      )

      const download = installDownloadStub()
      fireEvent.click(screen.getByTestId('zones-export-button'))
      await waitFor(() => expect(download.blobs.length).toBeGreaterThan(0))
      const firstReport = JSON.parse(
        await download.blobs.at(-1)!.text(),
      ) as {
        kind: string
        data: {
          zones: Array<{ id: string; metrics: Record<string, unknown> }>
        }
      }
      expect(firstReport.kind).toBe('analytics')
      expect(firstReport.data.zones.map((zone) => zone.id).sort()).toEqual([
        'zone-1',
        'zone-2',
      ])
      expect(download.anchors.at(-1)?.download).toBe(
        'analytics-schedule-1.json',
      )
      const firstZone1 = firstReport.data.zones.find(
        (zone) => zone.id === 'zone-1',
      )!
      const firstZone2 = firstReport.data.zones.find(
        (zone) => zone.id === 'zone-2',
      )!
      expect(
        Number(firstZone1.metrics.averageDensity),
      ).toBeGreaterThan(0)
      expect(
        Number(firstZone2.metrics.averageDensity),
      ).toBeGreaterThan(0)

      fireEvent.click(screen.getByRole('button', { name: '2×' }))
      await waitFor(() =>
        expect(
          worker.posted.some(
            (message) =>
              typeof message === 'object' &&
              message !== null &&
              'kind' in message &&
              message.kind === 'setSpeed' &&
              'speed' in message &&
              message.speed === 2,
          ),
        ).toBe(true),
      )
      await advanceTimer(worker, 0)
      fireEvent.click(screen.getByTestId('zones-export-button'))
      await waitFor(() =>
        expect(download.blobs.length).toBeGreaterThanOrEqual(2),
      )
      const afterSpeedReport = JSON.parse(
        await download.blobs.at(-1)!.text(),
      ) as typeof firstReport
      expect(afterSpeedReport.data.zones).toEqual(firstReport.data.zones)

      fireEvent.click(screen.getByTestId('zone-list-item-zone-1'))
      await waitFor(() =>
        expect(screen.getByTestId('zone-name-input')).toHaveValue('Зона 1'),
      )
      fireEvent.change(screen.getByTestId('zone-width-input'), {
        target: { value: '8' },
      })
      fireEvent.click(screen.getByTestId('zone-save-button'))
      expect(screen.getByTestId('zone-confirm-dialog')).toHaveTextContent(
        'Сбросить метрики',
      )
      fireEvent.click(screen.getByTestId('zone-confirm-cancel'))
      expect(screen.queryByTestId('zone-confirm-dialog')).toBeNull()
      expect(screen.getByTestId('zone-rect-zone-1')).toHaveAttribute(
        'data-width',
        '10.0000',
      )
      fireEvent.click(screen.getByTestId('zone-save-button'))
      fireEvent.click(screen.getByTestId('zone-confirm-accept'))
      await waitFor(() =>
        expect(screen.queryByTestId('zone-confirm-dialog')).toBeNull(),
      )
      await waitFor(() =>
        expect(screen.getByTestId('zone-rect-zone-1')).toHaveAttribute(
          'data-width',
          '8.0000',
        ),
      )
      fireEvent.click(screen.getByTestId('zones-export-button'))
      await waitFor(() =>
        expect(download.blobs.length).toBeGreaterThanOrEqual(3),
      )
      const afterEditReport = JSON.parse(
        await download.blobs.at(-1)!.text(),
      ) as typeof firstReport
      const editedZone1 = afterEditReport.data.zones.find(
        (zone) => zone.id === 'zone-1',
      )!
      const unchangedZone2 = afterEditReport.data.zones.find(
        (zone) => zone.id === 'zone-2',
      )!
      expect(Number(editedZone1.metrics.averageDensity)).toBe(0)
      expect(unchangedZone2.metrics).toEqual(firstZone2.metrics)

      fireEvent.click(screen.getByTestId('simulation-reset-button'))
      await waitFor(() =>
        expect(screen.getByTestId('reset-confirm-dialog')).toBeInTheDocument(),
      )
      fireEvent.click(
        within(screen.getByTestId('reset-confirm-dialog')).getByRole(
          'button',
          { name: 'Сбросить' },
        ),
      )
      await waitFor(() =>
        expect(screen.getByTestId('simulation-status')).toHaveAttribute(
          'data-status',
          'idle',
        ),
      )
      expect(screen.getByTestId('zones-panel')).toHaveAttribute(
        'data-phase',
        'setup',
      )
      expect(screen.getByTestId('zone-list-item-zone-1')).toBeInTheDocument()
      expect(screen.getByTestId('zone-list-item-zone-2')).toBeInTheDocument()
    } finally {
      restoreLayout()
    }
  }, 40000)

  it('пишет .crowdrec с заданным интервалом, скачивает запись и не сбрасывает эксперимент при сбое экспорта', async () => {
    await seedData()
    render(<SimulationPage createController={createTestControllerFactory()} />)
    await chooseMapAndSchedule()
    fireEvent.change(screen.getByLabelText('Частота шагов, Гц'), {
      target: { value: '1' },
    })
    fireEvent.change(screen.getByLabelText('Интервал снимков записи, с'), {
      target: { value: '0' },
    })
    await waitFor(() =>
      expect(screen.getByTestId('simulation-launch-button')).toBeDisabled(),
    )
    expect(
      screen.getByLabelText('Интервал снимков записи, с'),
    ).toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(screen.getByLabelText('Интервал снимков записи, с'), {
      target: { value: '0.5' },
    })
    await waitFor(() =>
      expect(screen.getByTestId('simulation-launch-button')).toBeEnabled(),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Запустить' }))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'preparing',
      ),
    )
    const worker = trackedWorkers[0]!
    const launchMessage = worker.posted.find(
      (
        message,
      ): message is {
        kind: 'launch'
        input: { recordingIntervalSeconds: number }
      } =>
        typeof message === 'object' &&
        message !== null &&
        'kind' in message &&
        message.kind === 'launch',
    )!
    expect(launchMessage.input.recordingIntervalSeconds).toBe(0.5)

    await advanceTimer(worker, 0)
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'running',
      ),
    )
    await advanceTimer(worker, 1000)
    await waitFor(() =>
      expect(screen.getByTestId('simulation-time')).toHaveAttribute(
        'data-step',
        '1',
      ),
    )
    fireEvent.click(screen.getByTestId('simulation-pause-button'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'paused',
      ),
    )
    expect(screen.getByTestId('simulation-recording-info')).toHaveTextContent(
      '0.5',
    )

    const csv = installDownloadStub()
    const exportButton = screen.getByRole('button', { name: 'Статистика переходов CSV' })
    vi.mocked(URL.createObjectURL).mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    fireEvent.click(exportButton)
    await screen.findByText(/Не удалось скачать статистику переходов: disk full/)
    fireEvent.click(exportButton)
    await waitFor(() => expect(csv.anchors.at(-1)?.download).toBe('trips-schedule-1.csv'))
    expect(csv.blobs[0]!.type).toBe('text/csv;charset=utf-8')
    const content = await csv.blobs[0]!.text()
    expect(content).toContain('0;2;"Зал";01.05.2026 08:00:00')
    expect(content).not.toContain('Иванов')

    const download = installDownloadStub()
    fireEvent.click(screen.getByTestId('simulation-recording-download'))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-notice')).toHaveTextContent(
        'recording-schedule-1.crowdrec',
      ),
    )
    expect(download.blobs).toHaveLength(1)
    expect(download.blobs[0]!.size).toBeGreaterThan(50)
    expect(download.blobs[0]!.type).toBe('application/octet-stream')
    expect(download.anchors.at(-1)?.download).toBe(
      'recording-schedule-1.crowdrec',
    )

    fireEvent.click(screen.getByTestId('simulation-reset-button'))
    const dialog = await screen.findByTestId('reset-confirm-dialog')
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => {
        throw new Error('disk full')
      }),
    })
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Сохранить запись .crowdrec',
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('reset-save-error')).toHaveTextContent(
        'Эксперимент не сброшен',
      ),
    )
    expect(screen.getByTestId('simulation-status')).toHaveAttribute(
      'data-status',
      'paused',
    )
    expect(screen.getByTestId('reset-confirm-dialog')).toBeInTheDocument()

    const retryDownload = installDownloadStub()
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Сохранить запись .crowdrec',
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('reset-save-status')).toHaveTextContent(
        'recording-schedule-1.crowdrec',
      ),
    )
    expect(retryDownload.blobs).toHaveLength(1)
    expect(screen.getByTestId('simulation-status')).toHaveAttribute(
      'data-status',
      'paused',
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }))
    await waitFor(() =>
      expect(screen.queryByTestId('reset-confirm-dialog')).toBeNull(),
    )
    expect(screen.getByTestId('simulation-status')).toHaveAttribute(
      'data-status',
      'paused',
    )

    fireEvent.click(screen.getByTestId('simulation-reset-button'))
    const resetAgain = await screen.findByTestId('reset-confirm-dialog')
    fireEvent.click(
      within(resetAgain).getByRole('button', { name: 'Сбросить' }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'idle',
      ),
    )
    expect(screen.getByLabelText('Сохранённые карты')).toBeEnabled()
  }, 40000)

  it('требует подтверждения актуального снимка при конфликте импорта', async () => {
    const repo = new LocalRepository(getDatabase())
    const existing = { ...makeMap({ id: 'map-conflict' }), name: 'Старая карта' }
    await repo.saveMap(existing)
    render(<SimulationPage createController={createTestControllerFactory()} />)
    await waitFor(() =>
      expect(
        Array.from(
          (screen.getByLabelText('Сохранённые карты') as HTMLSelectElement)
            .options,
        ).some((option) => option.value === 'map-conflict'),
      ).toBe(true),
    )

    const incoming = { ...makeMap({ id: 'map-conflict' }), name: 'Из файла' }
    await uploadJsonFile(
      'Файл JSON карты',
      'map-conflict.json',
      serializeExchangeDocument(createMapDocument(incoming)),
    )
    const dialog = await screen.findByTestId('import-conflict-dialog')
    expect(dialog).toHaveTextContent('Старая карта')
    expect(dialog).toHaveTextContent('Из файла')

    await act(async () => {
      await repo.saveMap({ ...existing, name: 'Изменённая карта' })
    })
    fireEvent.click(
      within(screen.getByTestId('import-conflict-dialog')).getByRole(
        'button',
        { name: 'Заменить' },
      ),
    )
    await waitFor(() =>
      expect(screen.getByTestId('import-conflict-dialog')).toHaveTextContent(
        'Изменённая карта',
      ),
    )
    expect((await repo.getMap('map-conflict'))?.name).toBe('Изменённая карта')

    fireEvent.click(
      within(screen.getByTestId('import-conflict-dialog')).getByRole(
        'button',
        { name: 'Заменить' },
      ),
    )
    await waitFor(() =>
      expect(screen.queryByTestId('import-conflict-dialog')).toBeNull(),
    )
    expect((await repo.getMap('map-conflict'))?.name).toBe('Из файла')
    expect(screen.getByLabelText('Сохранённые карты')).toHaveValue(
      'map-conflict',
    )
  }, 30000)

  it('в StrictMode очищает подписки и Worker, а навигация защищает эксперимент', async () => {
    await seedData()
    const controllers: SimulationController[] = []
    const createController = (): SimulationController => {
      const worker = new InProcessWorker()
      trackedWorkers.push(worker)
      const controller = new SimulationController({ worker })
      const dispose = controller.dispose.bind(controller)
      controller.dispose = vi.fn(() => dispose())
      controllers.push(controller)
      return controller
    }
    const view = render(
      <StrictMode>
        <SimulationPage createController={createController} />
      </StrictMode>,
    )
    await waitForMapOptions()
    expect(controllers.length).toBeGreaterThanOrEqual(1)
    if (controllers.length > 1) {
      expect(controllers[0]?.dispose).toHaveBeenCalled()
    }
    view.unmount()
    for (const controller of controllers) {
      expect(controller.dispose).toHaveBeenCalled()
    }

    trackedWorkers = []
    const globalWorkerInstances: InProcessWorker[] = []
    class FakeBrowserWorker extends InProcessWorker {
      constructor() {
        super()
        globalWorkerInstances.push(this)
        trackedWorkers.push(this)
      }
    }
    vi.stubGlobal('Worker', FakeBrowserWorker)

    const router = createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: ['/simulation'] }),
    })
    render(<RouterProvider router={router} />)
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Симуляция' }),
    ).toBeInTheDocument()
    await chooseMapAndSchedule()
    fireEvent.change(screen.getByLabelText('Частота шагов, Гц'), {
      target: { value: '1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Запустить' }))
    await waitFor(() =>
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'preparing',
      ),
    )
    expect(globalWorkerInstances).toHaveLength(1)

    fireEvent.click(screen.getByRole('link', { name: 'Группы' }))
    const leaveDialog = await screen.findByTestId(
      'simulation-navigation-dialog',
    )
    expect(router.state.location.pathname).toBe('/simulation')
    expect(screen.getByTestId('simulation-background')).toHaveAttribute('inert')
    fireEvent.click(
      within(leaveDialog).getByRole('button', { name: 'Остаться' }),
    )
    await waitFor(() =>
      expect(screen.queryByTestId('simulation-navigation-dialog')).toBeNull(),
    )
    expect(router.state.location.pathname).toBe('/simulation')
    expect(screen.getByTestId('simulation-status')).toHaveAttribute(
      'data-status',
      'preparing',
    )

    fireEvent.click(screen.getByRole('link', { name: 'Группы' }))
    const leaveDialogAgain = await screen.findByTestId(
      'simulation-navigation-dialog',
    )
    fireEvent.click(
      within(leaveDialogAgain).getByRole('button', {
        name: 'Покинуть страницу',
      }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/groups'),
    )
    expect(globalWorkerInstances[0]?.terminated).toBe(true)
  }, 40000)

  it('выбирает точку карты до старта и в расчёте, сбрасывает выбор и запрашивает deferred поле', async () => {
    const restoreLayout = installCanvasLayout(800, 600)
    clearFlowFieldViews()
    try {
      const { repo } = await seedData()
      await repo.saveMap({ ...makeMap({ id: 'map-2' }), name: 'Другой этаж' })
      const createController = () => {
        const worker = new InProcessWorker({
          flowFieldSnapshotBudgetBytes: 0,
        })
        trackedWorkers.push(worker)
        return new SimulationController({ worker })
      }
      render(<SimulationPage createController={createController} />)
      const mapSelect = await waitForMapOptions()
      await waitFor(() =>
        expect(
          Array.from(mapSelect.options).some(
            (option) => option.value === 'map-2',
          ),
        ).toBe(true),
      )
      await chooseMapAndSchedule()
      await waitFor(() =>
        expect(screen.getByTestId('simulation-canvas')).toBeInTheDocument(),
      )

      // До старта: карточка точки из данных карты, галочка недоступна.
      clickCanvasAt({ x: 20, y: 20 })
      const info = await screen.findByTestId('simulation-point-info')
      expect(info).toHaveAttribute('data-point-id', ROOM_POINT_ID)
      expect(info).toHaveTextContent('Зал')
      expect(info).toHaveTextContent(`ID: ${ROOM_POINT_ID}`)
      expect(info).toHaveTextContent('Координаты: 20.00; 20.00 м')
      expect(info).toHaveTextContent('Занятость: 0/120')
      expect(info).toHaveTextContent('Пропускная способность: 1.50 чел/с')
      expect(
        screen.getByRole('checkbox', { name: 'Поле потоков' }),
      ).toBeDisabled()
      expect(
        screen.getByTestId('simulation-point-flow-field-unavailable'),
      ).toHaveTextContent('эксперимент ещё не запущен')

      clickCanvasAt({ x: 80, y: 80 })
      await waitFor(() =>
        expect(screen.queryByTestId('simulation-point-info')).toBeNull(),
      )

      // Смена карты снимает выбор точки.
      clickCanvasAt({ x: 20, y: 20 })
      await screen.findByTestId('simulation-point-info')
      fireEvent.change(mapSelect, { target: { value: 'map-2' } })
      await waitFor(() =>
        expect(screen.queryByTestId('simulation-point-info')).toBeNull(),
      )
      fireEvent.change(mapSelect, { target: { value: MAP_ID } })
      const scheduleSelect = screen.getByLabelText(
        'Сохранённые расписания',
      ) as HTMLSelectElement
      await waitFor(() =>
        expect(
          Array.from(scheduleSelect.options).some(
            (option) => option.value === SCHEDULE_ID,
          ),
        ).toBe(true),
      )
      fireEvent.change(scheduleSelect, { target: { value: SCHEDULE_ID } })
      await waitFor(() =>
        expect(screen.getByLabelText('Начало запуска')).toHaveValue(
          '2026-05-01T08:00',
        ),
      )

      // Запуск сбрасывает выбранную точку.
      clickCanvasAt({ x: 20, y: 20 })
      await screen.findByTestId('simulation-point-info')
      fireEvent.click(screen.getByTestId('simulation-launch-button'))
      await waitFor(() =>
        expect(screen.queryByTestId('simulation-point-info')).toBeNull(),
      )
      await waitFor(() =>
        expect(screen.getByTestId('simulation-status')).toHaveAttribute(
          'data-status',
          'preparing',
        ),
      )
      const worker = trackedWorkers[0]!
      let guard = 0
      while (
        screen.getByTestId('simulation-status').getAttribute('data-status') !==
          'running' &&
        guard < 200
      ) {
        const ran = await act(async () => {
          const result = worker.timer.runNextDueTask()
          await flushMicrotasks()
          return result
        })
        if (!ran) break
        guard += 1
      }
      expect(screen.getByTestId('simulation-status')).toHaveAttribute(
        'data-status',
        'running',
      )

      // Во время движения точка выбирается, а deferred поле запрашивается один раз.
      clickCanvasAt({ x: 20, y: 20 })
      const liveInfo = await screen.findByTestId('simulation-point-info')
      expect(liveInfo).toHaveAttribute('data-occupancy', '0')
      expect(liveInfo).toHaveAttribute('data-capacity', '120')
      await waitFor(() =>
        expect(
          worker.posted.filter(
            (message) =>
              typeof message === 'object' &&
              message !== null &&
              'kind' in message &&
              message.kind === 'requestFlowField' &&
              'goalPointId' in message &&
              message.goalPointId === ROOM_POINT_ID,
          ),
        ).toHaveLength(1),
      )
      await flushMicrotasks()
      await waitFor(() =>
        expect(
          screen.getByRole('checkbox', { name: 'Поле потоков' }),
        ).toBeEnabled(),
      )
      const requestCount = worker.posted.filter(
        (message) =>
          typeof message === 'object' &&
          message !== null &&
          'kind' in message &&
          message.kind === 'requestFlowField',
      ).length
      expect(requestCount).toBe(1)
      fireEvent.click(screen.getByRole('checkbox', { name: 'Поле потоков' }))
      expect(screen.getByRole('checkbox', { name: 'Поле потоков' })).toBeChecked()
      expect(screen.getByTestId('simulation-point-info')).toHaveAttribute(
        'data-flow-field-checked',
        'true',
      )
      // Повторные снимки не теряют выбранную точку.
      await advanceTimer(worker, 100)
      expect(screen.getByTestId('simulation-point-info')).toHaveAttribute(
        'data-point-id',
        ROOM_POINT_ID,
      )
      expect(
        worker.posted.filter(
          (message) =>
            typeof message === 'object' &&
            message !== null &&
            'kind' in message &&
            message.kind === 'requestFlowField',
        ).length,
      ).toBe(1)
    } finally {
      clearFlowFieldViews()
      restoreLayout()
    }
  }, 40000)
})
