import { describe, expect, it } from 'vitest'
import {
  SIMULATION_PROTOCOL_VERSION,
  type ControllerToWorkerMessage,
  type SnapshotMessage,
  type WorkerToControllerMessage,
} from './protocol'
import {
  SimulationWorkerRuntime,
  type SimulationWorkerRuntimeOptions,
  type SimulationWorkerTimer,
} from './simulation-worker'
import {
  SimulationController,
  type SimulationControllerEvent,
  type SimulationWorkerLike,
} from './simulation-controller'
import type { SimulationLaunchInput } from '@/engine/core'
import {
  makeOversizedRadiusLaunchInput,
  makeSmallLaunchInput,
} from '@/engine/core/test-scene'
import { tryParseLocalDateTime } from '@/models/time'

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
    this.tasks.set(id, {
      dueMs: this.nowMs + Math.max(0, delayMs),
      callback,
    })
    return id as unknown as ReturnType<typeof setTimeout>
  }

  clearTimeout(handle: ReturnType<typeof setTimeout>): void {
    this.tasks.delete(handle as unknown as number)
  }

  now(): number {
    return this.nowMs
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
      if (guard > 1_000_000) {
        throw new Error('Слишком много задач таймера в тесте')
      }
    }
    this.nowMs = Math.max(this.nowMs, target)
  }
}

function cloneForReceiver<T>(
  message: T,
  transferables?: Transferable[],
): T {
  if (transferables && transferables.length > 0) {
    return structuredClone(message, { transfer: transferables })
  }
  return structuredClone(message)
}

interface RuntimeHarness {
  readonly runtime: SimulationWorkerRuntime
  readonly timer: ManualTimer
  readonly messages: WorkerToControllerMessage[]
  readonly transfers: Transferable[][]
  readonly snapshotTransfers: Transferable[][]
  readonly snapshots: SnapshotMessage[]
  ack(snapshot: SnapshotMessage): void
  ackAll(): void
}

function createRuntimeHarness(
  options: {
    readonly maxInFlightSnapshots?: number
    readonly snapshotIntervalMs?: number
    readonly maxStepsPerSlice?: number
    readonly sliceBudgetMs?: number
    readonly maxPreparationStepsPerSlice?: number
  } = {},
  hooks?: {
    onStep?(observation: {
      readonly completedSteps: number
      readonly dtSeconds: number
    }): void
  },
): RuntimeHarness {
  const timer = new ManualTimer()
  const messages: WorkerToControllerMessage[] = []
  const transfers: Transferable[][] = []
  const snapshotTransfers: Transferable[][] = []
  const snapshots: SnapshotMessage[] = []
  let runtime!: SimulationWorkerRuntime
  runtime = new SimulationWorkerRuntime({
    postMessage: (message, transferables) => {
      const cloned = cloneForReceiver(message, transferables)
      messages.push(cloned)
      transfers.push(transferables ?? [])
      if (cloned.kind === 'snapshot') {
        snapshots.push(cloned)
        snapshotTransfers.push(transferables ?? [])
      }
    },
    options: { timer, ...options },
    ...(hooks !== undefined
      ? {
          hooks: {
            onStep(observation) {
              hooks.onStep?.(observation)
            },
          },
        }
      : {}),
  })
  const ack = (snapshot: SnapshotMessage): void => {
    runtime.handleMessage({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'ackSnapshot',
      runId: snapshot.runId,
      sequence: snapshot.sequence,
    })
  }
  const ackAll = (): void => {
    for (const snapshot of snapshots) ack(snapshot)
  }
  return {
    runtime,
    timer,
    messages,
    transfers,
    snapshotTransfers,
    snapshots,
    ack,
    ackAll,
  }
}

function sendLaunch(
  runtime: SimulationWorkerRuntime,
  runId: string,
  input: ReturnType<typeof makeSmallLaunchInput>,
): void {
  runtime.handleMessage({
    protocolVersion: SIMULATION_PROTOCOL_VERSION,
    kind: 'launch',
    runId,
    requestId: `launch-${runId}`,
    input,
  })
}

function sendCommand(
  runtime: SimulationWorkerRuntime,
  runId: string,
  requestId: string,
  command: Record<string, unknown>,
): void {
  runtime.handleMessage({
    protocolVersion: SIMULATION_PROTOCOL_VERSION,
    kind: command.kind,
    runId,
    requestId,
    ...command,
  } as unknown as ControllerToWorkerMessage)
}

function latestSnapshot(
  messages: readonly WorkerToControllerMessage[],
): SnapshotMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.kind === 'snapshot') return message
  }
  return undefined
}

function commandResults(messages: readonly WorkerToControllerMessage[]) {
  return messages.filter((message) => message.kind === 'commandResult')
}

describe('рантайм Dedicated Web Worker', () => {
  it('готовит расчёт с прогрессом, ограничивает очередь снимков и не отсоединяет массивы движка', () => {
    const harness = createRuntimeHarness({
      maxInFlightSnapshots: 1,
      snapshotIntervalMs: 0,
    })
    const { runtime, timer, messages, transfers, snapshotTransfers, snapshots } =
      harness
    const input = makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } })
    sendLaunch(runtime, 'run-1', input)
    sendCommand(runtime, 'run-1', 'speed-60', {
      kind: 'setSpeed',
      speed: 60,
    })
    expect(messages.some((message) => message.kind === 'commandResult')).toBe(
      true,
    )

    timer.advance(0)
    expect(
      messages.some((message) => message.kind === 'preparationProgress'),
    ).toBe(true)
    expect(messages.some((message) => message.kind === 'prepared')).toBe(true)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.step).toBe(0)
    expect(snapshots[0]?.status).toBe('running')
    expect(snapshotTransfers[0]).toHaveLength(5)
    expect(new Set(snapshotTransfers[0]).size).toBe(5)

    // Пока первый снимок не подтверждён, новые не отправляются в очередь.
    timer.advance(50)
    sendCommand(runtime, 'run-1', 'select-1', {
      kind: 'selectAgent',
      agentId: 'agent-1',
    })
    sendCommand(runtime, 'run-1', 'speed-2', {
      kind: 'setSpeed',
      speed: 2,
    })
    sendCommand(runtime, 'run-1', 'pause-1', { kind: 'pause' })
    expect(snapshots).toHaveLength(1)
    const pauseResult = commandResults(messages).at(-1)
    expect(pauseResult).toMatchObject({ ok: true, status: 'paused' })

    harness.ack(snapshots[0]!)
    expect(snapshots).toHaveLength(2)
    const latest = snapshots[1]!
    expect(latest.sequence).toBe(2)
    expect(latest.status).toBe('paused')
    expect(latest.speed).toBe(2)
    expect(latest.step).toBeGreaterThan(0)
    expect(latest.count).toBe(1)
    expect(ArrayBuffer.isView(latest.x)).toBe(true)
    expect(latest.x.length).toBe(1)
    expect(Number.isFinite(latest.x[0])).toBe(true)
    expect(latest.x[0]).not.toBe(0)
    expect(ArrayBuffer.isView(latest.active)).toBe(true)
    expect(latest.points.length).toBe(3)
    expect(latest.selectedAgent?.agentId).toBe('agent-1')
    expect(snapshotTransfers[1]).toHaveLength(5)
    expect(snapshotTransfers[0]![0]).not.toBe(snapshotTransfers[1]![0])
    expect(latest.x.buffer).not.toBe(snapshots[0]!.x.buffer)

    harness.ack(latest)
    expect(snapshots).toHaveLength(2)
    expect(
      transfers.every((list) => list.every((item) => item instanceof ArrayBuffer)),
    ).toBe(true)
  })

  it('защищён от устаревших сообщений и версий протокола', () => {
    const harness = createRuntimeHarness({ maxInFlightSnapshots: 4 })
    const { runtime, timer, messages } = harness
    const input = makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } })
    sendLaunch(runtime, 'run-old', input)
    timer.advance(0)
    harness.ackAll()
    const oldMessageCount = messages.length

    sendLaunch(runtime, 'run-new', input)
    sendCommand(runtime, 'run-old', 'stale-pause', { kind: 'pause' })
    const staleResult = commandResults(messages).at(-1)
    expect(staleResult).toMatchObject({
      runId: 'run-old',
      ok: false,
      code: 'STALE_RUN',
      status: 'preparing',
    })
    // Устаревшее подтверждение не должно менять состояние нового запуска.
    runtime.handleMessage({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'ackSnapshot',
      runId: 'run-old',
      sequence: 1,
    })
    runtime.handleMessage({
      protocolVersion: 99,
      kind: 'pause',
      runId: 'run-new',
    })
    const protocolError = messages.at(-1)
    expect(protocolError).toMatchObject({
      kind: 'error',
      code: 'UNSUPPORTED_PROTOCOL',
      status: 'preparing',
    })
    timer.advance(0)
    expect(harness.snapshots.at(-1)?.runId).toBe('run-new')
    expect(
      messages
        .slice(oldMessageCount)
        .some(
          (message) =>
            'runId' in message &&
            message.runId === 'run-old' &&
            message.kind !== 'commandResult',
        ),
    ).toBe(false)
  })

  it('отвечает на паузу, продолжение, сброс и скорости без пропуска шагов', () => {
    const harness = createRuntimeHarness({
      maxInFlightSnapshots: 100,
      snapshotIntervalMs: 0,
    })
    const { runtime, timer, messages, snapshots } = harness
    const input = makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } })
    sendLaunch(runtime, 'run-1', input)
    sendCommand(runtime, 'run-1', 'speed-10', {
      kind: 'setSpeed',
      speed: 10,
    })
    timer.advance(0)
    const initial = latestSnapshot(messages)!
    expect(initial.step).toBe(0)

    timer.advance(25)
    const beforePause = latestSnapshot(messages)!
    expect(beforePause.step).toBe(2)
    expect(beforePause.status).toBe('running')

    const pauseIndex = messages.length
    sendCommand(runtime, 'run-1', 'pause-1', { kind: 'pause' })
    expect(messages.slice(pauseIndex)[0]).toMatchObject({
      kind: 'commandResult',
      ok: true,
      status: 'paused',
    })
    const paused = latestSnapshot(messages)!
    expect(paused.status).toBe('paused')
    expect(paused.step).toBe(2)
    const pausedTime = paused.modelTimeMs
    const pausedX = paused.x[0]

    timer.advance(500)
    sendCommand(runtime, 'run-1', 'request-paused', {
      kind: 'requestSnapshot',
    })
    const stillPaused = latestSnapshot(messages)!
    expect(stillPaused.step).toBe(2)
    expect(stillPaused.modelTimeMs).toBe(pausedTime)
    expect(stillPaused.x[0]).toBe(pausedX)

    sendCommand(runtime, 'run-1', 'resume-1', { kind: 'resume' })
    expect(messages.at(-1)).toMatchObject({
      kind: 'snapshot',
      status: 'running',
      step: 2,
    })
    timer.advance(15)
    expect(latestSnapshot(messages)!.step).toBe(3)

    sendCommand(runtime, 'run-1', 'bad-speed', {
      kind: 'setSpeed',
      speed: 3,
    })
    expect(messages.at(-1)).toMatchObject({
      kind: 'commandResult',
      ok: false,
      code: 'UNSUPPORTED_SPEED',
      status: 'running',
    })
    sendCommand(runtime, 'run-1', 'speed-1', {
      kind: 'setSpeed',
      speed: 0.25,
    })
    expect(messages.at(-1)).toMatchObject({
      kind: 'snapshot',
      speed: 0.25,
    })

    sendCommand(runtime, 'run-1', 'reset-1', { kind: 'reset' })
    const resetSnapshot = latestSnapshot(messages)!
    expect(resetSnapshot.status).toBe('paused')
    expect(resetSnapshot.step).toBe(0)
    expect(resetSnapshot.x[0]).toBe(1)
    expect(resetSnapshot.y[0]).toBe(2)
    timer.advance(500)
    sendCommand(runtime, 'run-1', 'request-after-reset', {
      kind: 'requestSnapshot',
    })
    expect(latestSnapshot(messages)!.step).toBe(0)

    sendCommand(runtime, 'run-1', 'resume-again', { kind: 'resume' })
    timer.advance(1000)
    const afterResetRun = latestSnapshot(messages)!
    expect(afterResetRun.step).toBeGreaterThan(0)
    expect(afterResetRun.step).toBeLessThanOrEqual(2)
    expect(snapshots.length).toBeGreaterThan(0)
  })

  it('отменяет и сбрасывает подготовку отзывчиво, а пауза во время подготовки применяется к старту', () => {
    const harness = createRuntimeHarness({ maxInFlightSnapshots: 4 })
    const { runtime, timer, messages } = harness
    const input = makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } })

    sendLaunch(runtime, 'run-cancel', input)
    sendCommand(runtime, 'run-cancel', 'cancel-1', {
      kind: 'cancelPreparation',
    })
    expect(messages.at(-1)).toMatchObject({
      kind: 'commandResult',
      ok: true,
      status: 'cancelled',
    })
    timer.advance(0)
    expect(
      messages.some(
        (message) => message.kind === 'prepared' && message.runId === 'run-cancel',
      ),
    ).toBe(false)

    sendLaunch(runtime, 'run-pause', input)
    sendCommand(runtime, 'run-pause', 'pause-prep', { kind: 'pause' })
    expect(messages.at(-1)).toMatchObject({
      kind: 'commandResult',
      ok: true,
      status: 'preparing',
    })
    timer.advance(0)
    const pausedSnapshot = latestSnapshot(messages)
    expect(pausedSnapshot).toMatchObject({
      runId: 'run-pause',
      status: 'paused',
      step: 0,
    })
    timer.advance(200)
    sendCommand(runtime, 'run-pause', 'request-paused', {
      kind: 'requestSnapshot',
    })
    expect(latestSnapshot(messages)?.step).toBe(0)

    sendLaunch(runtime, 'run-reset-prep', input)
    sendCommand(runtime, 'run-reset-prep', 'reset-prep', { kind: 'reset' })
    expect(messages.at(-1)).toMatchObject({
      kind: 'commandResult',
      ok: true,
      status: 'preparing',
    })
    timer.advance(0)
    expect(latestSnapshot(messages)).toMatchObject({
      runId: 'run-reset-prep',
      status: 'paused',
      step: 0,
    })
  })

  it('отклоняет сырой запуск settings: null структурированно', () => {
    const harness = createRuntimeHarness()
    sendLaunch(
      harness.runtime,
      'run-null-settings',
      {
        ...makeSmallLaunchInput(),
        settings: null,
      } as unknown as ReturnType<typeof makeSmallLaunchInput>,
    )
    const rejected = harness.messages.find(
      (message) =>
        message.kind === 'launchRejected' &&
        message.runId === 'run-null-settings',
    )
    expect(rejected).toBeDefined()
    if (rejected?.kind === 'launchRejected') {
      expect(
        rejected.validation.issues.some(
          (issue) => issue.code === 'INVALID_SETTINGS',
        ),
      ).toBe(true)
    }
    expect(
      harness.messages.some(
        (message) =>
          message.kind === 'prepared' || message.kind === 'snapshot',
      ),
    ).toBe(false)
    expect(harness.timer.now()).toBe(0)
  })

  it('сообщает ошибку подготовки RangeError для UI', () => {
    const harness = createRuntimeHarness()
    sendLaunch(
      harness.runtime,
      'run-bad',
      makeOversizedRadiusLaunchInput() as ReturnType<
        typeof makeSmallLaunchInput
      >,
    )
    harness.timer.advance(0)
    const error = harness.messages.find((message) => message.kind === 'error')
    expect(error).toMatchObject({
      kind: 'error',
      runId: 'run-bad',
      status: 'failed',
      code: 'PREPARATION_FAILED',
    })
    expect(harness.runtime.currentStatus).toBe('failed')
    expect(
      harness.messages.some((message) => message.kind === 'snapshot'),
    ).toBe(false)
  })

  it('вызывает хуки шага в рантайме Worker', () => {
    const steps: number[] = []
    const harness = createRuntimeHarness(
      { maxInFlightSnapshots: 10 },
      {
        onStep(observation) {
          steps.push(observation.completedSteps)
        },
      },
    )
    sendLaunch(
      harness.runtime,
      'run-hooks',
      makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } }),
    )
    sendCommand(harness.runtime, 'run-hooks', 'speed-10', {
      kind: 'setSpeed',
      speed: 10,
    })
    harness.timer.advance(0)
    harness.timer.advance(25)
    expect(steps).toEqual([1, 2])
  })

  it('даёт одинаковое состояние на одинаковых шагах при разных скоростях и без рендера', () => {
    const collectAtStep = (speed: number): ReturnType<typeof snapshotState> => {
      const harness = createRuntimeHarness({
        maxInFlightSnapshots: 100,
        snapshotIntervalMs: 0,
      })
      const input = makeSmallLaunchInput({
        settings: { stepFrequencyHz: 10, seed: 77 },
        renderEnabled: true,
      })
      sendLaunch(harness.runtime, 'run-det', input)
      sendCommand(harness.runtime, 'run-det', 'speed', {
        kind: 'setSpeed',
        speed,
      })
      harness.timer.advance(0)
      const stepIntervalMs = (1 / 10 / speed) * 1000
      harness.timer.advance(stepIntervalMs * 5)
      sendCommand(harness.runtime, 'run-det', 'snap', {
        kind: 'requestSnapshot',
      })
      const snapshot = latestSnapshot(harness.messages)!
      return snapshotState(snapshot)
    }
    const slow = collectAtStep(1)
    const fast = collectAtStep(5)
    expect(slow.step).toBe(5)
    expect(fast).toEqual(slow)

    const collectFinal = (
      speed: number,
      renderEnabled: boolean,
    ): ReturnType<typeof snapshotState> => {
      const harness = createRuntimeHarness({
        maxInFlightSnapshots: 10,
        snapshotIntervalMs: 1_000_000_000,
      })
      const input = makeSmallLaunchInput({
        settings: { stepFrequencyHz: 10, seed: 77 },
        renderEnabled,
      })
      sendLaunch(harness.runtime, 'run-det-final', input)
      sendCommand(harness.runtime, 'run-det-final', 'speed', {
        kind: 'setSpeed',
        speed,
      })
      harness.timer.advance(0)
      if (renderEnabled) {
        harness.timer.advance((120_000 / speed) + 100)
      }
      const snapshot = latestSnapshot(harness.messages)!
      expect(snapshot.status).toBe('completed')
      expect(snapshot.step).toBe(1200)
      return snapshotState(snapshot)
    }
    const visualFinal = collectFinal(60, true)
    const headlessFinal = collectFinal(1, false)
    expect(headlessFinal).toEqual(visualFinal)
  })
})

function snapshotState(snapshot: SnapshotMessage) {
  return {
    step: snapshot.step,
    modelTimeMs: snapshot.modelTimeMs,
    x: Array.from(snapshot.x),
    y: Array.from(snapshot.y),
    vx: Array.from(snapshot.vx),
    vy: Array.from(snapshot.vy),
    active: Array.from(snapshot.active),
  }
}

class ManualWorkerBridge implements SimulationWorkerLike {
  private readonly timer = new ManualTimer()
  private readonly runtime: SimulationWorkerRuntime
  private readonly messageListeners: ((event: MessageEvent) => void)[] = []
  private readonly errorListeners: ((event: ErrorEvent) => void)[] = []
  readonly sent: ControllerToWorkerMessage[] = []
  readonly received: WorkerToControllerMessage[] = []

  constructor(
    options: Omit<SimulationWorkerRuntimeOptions, 'timer'> = {},
  ) {
    this.runtime = new SimulationWorkerRuntime({
      postMessage: (message, transferables) => {
        const cloned = cloneForReceiver(message, transferables)
        this.received.push(cloned)
        for (const listener of this.messageListeners) {
          listener({ data: cloned } as MessageEvent)
        }
      },
      options: { timer: this.timer, ...options },
    })
  }

  get manualTimer(): ManualTimer {
    return this.timer
  }

  postMessage(message: unknown): void {
    const controllerMessage = message as ControllerToWorkerMessage
    this.sent.push(controllerMessage)
    this.runtime.handleMessage(cloneForReceiver(controllerMessage))
  }

  addEventListener(
    type: 'message' | 'error',
    listener: ((event: MessageEvent) => void) | ((event: ErrorEvent) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.push(listener as (event: MessageEvent) => void)
    } else {
      this.errorListeners.push(listener as (event: ErrorEvent) => void)
    }
  }

  terminate(): void {
    this.runtime.dispose()
  }

  emitStaleSnapshot(snapshot: SnapshotMessage): void {
    const stale: SnapshotMessage = {
      ...cloneForReceiver(snapshot),
      runId: 'stale-run',
      sequence: 999,
    }
    for (const listener of this.messageListeners) {
      listener({ data: stale } as MessageEvent)
    }
  }
}

describe('контроллер запуска', () => {
  it('блокирует запуск без групп и не отправляет задание в Worker', async () => {
    const worker = new ManualWorkerBridge()
    const controller = new SimulationController({ worker })
    const events: SimulationControllerEvent[] = []
    controller.subscribe((event) => events.push(event))
    const input = makeSmallLaunchInput()
    const result = await controller.launch({ ...input, groups: [] })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.validation.missingGroupIds).toEqual(['group-1'])
    }
    expect(worker.sent).toHaveLength(0)
    expect(events.some((event) => event.type === 'launchRejected')).toBe(true)
    expect(controller.status).toBe('idle')
    controller.dispose()
  })

  it('возвращает структурированный отказ для settings: null и не шлёт launch', async () => {
    const worker = new ManualWorkerBridge()
    const controller = new SimulationController({ worker })
    const events: SimulationControllerEvent[] = []
    controller.subscribe((event) => events.push(event))
    const malformed = {
      ...makeSmallLaunchInput(),
      settings: null,
    } as unknown as SimulationLaunchInput
    const result = await controller.launch(malformed)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.validation.ready).toBe(false)
      expect(
        result.validation.issues.some(
          (issue) =>
            issue.code === 'INVALID_SETTINGS' && issue.field === 'settings',
        ),
      ).toBe(true)
    }
    expect(worker.sent).toHaveLength(0)
    expect(controller.status).toBe('idle')
    expect(events.some((event) => event.type === 'launchRejected')).toBe(true)
    controller.dispose()
  })

  it('атомарно сбрасывает запуск на progress complete без повторной подготовки', async () => {
    const worker = new ManualWorkerBridge({
      maxInFlightSnapshots: 10,
      maxPreparationStepsPerSlice: 1,
      sliceBudgetMs: 0,
    })
    const controller = new SimulationController({ worker })
    const base = makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } })
    const input: SimulationLaunchInput = {
      ...base,
      period: {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:01',
      },
      schedule: {
        ...base.schedule,
        records: [base.schedule.records[0]!],
      },
    }
    let resetPromise:
      | ReturnType<SimulationController['reset']>
      | undefined
    let progressCompleteCount = 0
    const stop = controller.subscribe((event) => {
      if (
        event.type === 'preparationProgress' &&
        event.message.progress.phase === 'complete'
      ) {
        progressCompleteCount += 1
        if (!resetPromise) resetPromise = controller.reset()
      }
    })
    const launched = await controller.launch(input)
    expect(launched.ok).toBe(true)
    if (!launched.ok) return
    worker.manualTimer.advance(0)
    expect(progressCompleteCount).toBe(1)
    expect(resetPromise).toBeDefined()
    const resetResult = await resetPromise!
    expect(resetResult).toMatchObject({ ok: true, status: 'paused' })
    expect(controller.status).toBe('paused')
    expect(controller.getState().error).toBeNull()
    const snapshot = controller.getState().lastSnapshot!
    expect(snapshot.status).toBe('paused')
    expect(snapshot.step).toBe(0)
    expect(snapshot.modelTimeMs).toBe(
      tryParseLocalDateTime('2026-05-01T09:00'),
    )
    const runMessages = worker.received.filter(
      (message) =>
        'runId' in message && message.runId === launched.runId,
    )
    expect(
      runMessages.some((message) => message.kind === 'error'),
    ).toBe(false)
    const prepared = runMessages.filter(
      (message) => message.kind === 'prepared',
    )
    expect(prepared).toHaveLength(1)
    expect(prepared[0]).toMatchObject({ status: 'paused' })
    expect(
      runMessages
        .filter((message) => message.kind === 'snapshot')
        .every(
          (message) =>
            message.kind === 'snapshot' &&
            message.status === 'paused' &&
            message.step === 0,
        ),
    ).toBe(true)

    worker.manualTimer.advance(500)
    await controller.requestSnapshot()
    expect(controller.status).toBe('paused')
    expect(controller.getState().lastSnapshot?.step).toBe(0)
    expect(controller.getState().lastSnapshot?.status).toBe('paused')
    stop()
    controller.dispose()
  })

  it('проводит запуск, выбор агента, паузу, продолжение и сброс', async () => {
    const worker = new ManualWorkerBridge({ maxInFlightSnapshots: 10 })
    const controller = new SimulationController({ worker })
    const events: SimulationControllerEvent[] = []
    controller.subscribe((event) => events.push(event))
    const launched = await controller.launch(
      makeSmallLaunchInput({ settings: { stepFrequencyHz: 10, seed: 5 } }),
    )
    expect(launched.ok).toBe(true)
    const runId = controller.runId!
    worker.manualTimer.advance(0)
    expect(controller.status).toBe('running')
    expect(controller.getState().agents).toHaveLength(1)
    expect(controller.getState().seed).toBe(5)
    expect(controller.getState().appliedSettings?.stepFrequencyHz).toBe(10)
    expect(events.some((event) => event.type === 'preparationProgress')).toBe(
      true,
    )
    expect(events.some((event) => event.type === 'prepared')).toBe(true)
    expect(controller.getState().lastSnapshot?.step).toBe(0)

    const initialSelect = await controller.selectAgent('agent-1')
    expect(initialSelect.ok).toBe(true)
    const selectedInitial = controller.getState().lastSnapshot!
    expect(selectedInitial.selectedAgent).toMatchObject({
      agentId: 'agent-1',
      fullName: 'Иванов Иван Иванович',
      goalPointId: 'room-a',
      speedMps: 0,
    })
    expect(selectedInitial.selectedAgent?.route?.status).toBe('ok')
    expect(selectedInitial.selectedAgent?.route?.points.length).toBeGreaterThanOrEqual(
      2,
    )
    expect(selectedInitial.points.length).toBe(3)
    expect(selectedInitial.unreachableCount).toBe(0)

    const speedResult = await controller.setSpeed(5)
    expect(speedResult).toMatchObject({ ok: true, status: 'running' })
    worker.manualTimer.advance(100)
    const snapshotResult = await controller.requestSnapshot()
    expect(snapshotResult.ok).toBe(true)
    const afterSteps = controller.getState().lastSnapshot!
    expect(afterSteps.step).toBe(5)
    expect(afterSteps.speed).toBe(5)
    const selectedSnapshot = controller.getState().lastSnapshot!
    expect(selectedSnapshot.selectedAgent?.agentId).toBe('agent-1')
    expect(selectedSnapshot.selectedAgent?.speedMps).toBeGreaterThan(0)

    const unknown = await controller.selectAgent('missing-agent')
    expect(unknown).toMatchObject({
      ok: false,
      code: 'UNKNOWN_AGENT',
      status: 'running',
    })

    // Устаревший снимок другого запуска игнорируется.
    const beforeStale = controller.getState().lastSnapshot
    worker.emitStaleSnapshot(selectedSnapshot)
    expect(controller.getState().lastSnapshot).toBe(beforeStale)
    expect(controller.runId).toBe(runId)

    const paused = await controller.pause()
    expect(paused).toMatchObject({ ok: true, status: 'paused' })
    expect(controller.status).toBe('paused')
    const pausedStep = controller.getState().lastSnapshot!.step
    worker.manualTimer.advance(200)
    await controller.requestSnapshot()
    expect(controller.getState().lastSnapshot?.step).toBe(pausedStep)
    expect(controller.getState().lastSnapshot?.status).toBe('paused')

    const resumed = await controller.resume()
    expect(resumed).toMatchObject({ ok: true, status: 'running' })
    worker.manualTimer.advance(25)
    await controller.requestSnapshot()
    expect(controller.getState().lastSnapshot!.step).toBeGreaterThan(pausedStep)
    expect(controller.getState().lastSnapshot!.step).toBe(pausedStep + 1)

    const reset = await controller.reset()
    expect(reset).toMatchObject({ ok: true, status: 'paused' })
    const resetSnapshot = controller.getState().lastSnapshot!
    expect(resetSnapshot.step).toBe(0)
    expect(resetSnapshot.status).toBe('paused')
    expect(resetSnapshot.x[0]).toBe(1)
    expect(resetSnapshot.y[0]).toBe(2)
    worker.manualTimer.advance(100)
    await controller.requestSnapshot()
    expect(controller.getState().lastSnapshot!.step).toBe(0)
    controller.dispose()
  })

  it('применяет паузу во время подготовки и отменяет подготовку', async () => {
    const worker = new ManualWorkerBridge()
    const controller = new SimulationController({ worker })
    const input = makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } })

    const first = await controller.launch(input)
    expect(first.ok).toBe(true)
    const pauseDuringPrep = await controller.pause()
    expect(pauseDuringPrep).toMatchObject({ ok: true, status: 'preparing' })
    worker.manualTimer.advance(0)
    expect(controller.status).toBe('paused')
    expect(controller.getState().lastSnapshot).toMatchObject({
      status: 'paused',
      step: 0,
    })

    const second = await controller.launch(input)
    expect(second.ok).toBe(true)
    const cancelled = await controller.cancelPreparation()
    expect(cancelled).toMatchObject({ ok: true, status: 'cancelled' })
    expect(controller.status).toBe('cancelled')
    worker.manualTimer.advance(0)
    expect(controller.getState().lastSnapshot).toBeNull()
    controller.dispose()
  })

  it('показывает ошибку подготовки RangeError как состояние failed', async () => {
    const worker = new ManualWorkerBridge()
    const controller = new SimulationController({ worker })
    const events: SimulationControllerEvent[] = []
    controller.subscribe((event) => events.push(event))
    const launched = await controller.launch(
      makeOversizedRadiusLaunchInput(),
    )
    expect(launched.ok).toBe(true)
    worker.manualTimer.advance(0)
    expect(controller.status).toBe('failed')
    expect(controller.getState().error?.code).toBe('PREPARATION_FAILED')
    expect(events.some((event) => event.type === 'error')).toBe(true)
    controller.dispose()
  })

  it('без рендера идёт до конца без ожидания часов и периодических снимков', async () => {
    const worker = new ManualWorkerBridge({ maxInFlightSnapshots: 100 })
    const controller = new SimulationController({ worker })
    const launched = await controller.launch(
      makeSmallLaunchInput({
        settings: { stepFrequencyHz: 10 },
        renderEnabled: false,
      }),
    )
    expect(launched.ok).toBe(true)
    worker.manualTimer.advance(0)
    expect(worker.manualTimer.now()).toBe(0)
    expect(controller.status).toBe('completed')
    const final = controller.getState().lastSnapshot!
    expect(final.step).toBe(1200)
    expect(final.status).toBe('completed')
    expect(final.renderEnabled).toBe(false)
    expect(
      worker.received.filter(
        (message) =>
          message.kind === 'snapshot' &&
          message.status === 'running' &&
          message.step > 0,
      ),
    ).toHaveLength(0)
    controller.dispose()
  })
})
