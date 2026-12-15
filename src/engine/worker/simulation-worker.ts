import {
  createSimulationLaunchSnapshot,
  isSimulationSpeed,
  isValidSimulationZoneId,
  parseSimulationAnalyticsReportMeta,
  parseSimulationZoneConfig,
  SIMULATION_SPEEDS,
  SimulationRun,
  type SimulationLaunchSnapshot,
  type SimulationLaunchValidation,
  type SimulationPreparationProgress,
  type SimulationRunStatus,
  type SimulationSnapshotStatus,
  type SimulationSpeed,
  type SimulationStepHooks,
} from '@/engine/core'
import { DEFAULT_FLOW_FIELD_VIEW_BUDGET_BYTES } from '@/engine/flow-field-view/types'
import {
  createAnalyticsDocument,
  serializeExchangeDocument,
} from '@/models/documents'
import {
  SIMULATION_PROTOCOL_VERSION,
  type AnalyticsReportMessage,
  type CommandResultMessage,
  type ControllerToWorkerMessage,
  type FlowFieldMessage,
  type FlowFieldsMessage,
  type PreparedMessage,
  type PreparationProgressMessage,
  type RecordingExportMessage,
  type SimulationCommandKind,
  type SnapshotMessage,
  type WorkerErrorMessage,
  type WorkerToControllerMessage,
  type ZoneAnalyticsMessage,
} from './protocol'

export interface SimulationWorkerTimer {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>
  clearTimeout(handle: ReturnType<typeof setTimeout>): void
  now(): number
}

export interface SimulationWorkerRuntimeOptions {
  /** Максимум одновременно отправленных снимков без подтверждения. */
  readonly maxInFlightSnapshots?: number
  /** Частота периодических снимков при включённом рендере, мс реального времени. */
  readonly snapshotIntervalMs?: number
  /** Верхняя граница шагов модели за одну порцию работы. */
  readonly maxStepsPerSlice?: number
  /** Бюджет времени порции работы, мс. */
  readonly sliceBudgetMs?: number
  /** Верхняя граница шагов подготовки за одну порцию. */
  readonly maxPreparationStepsPerSlice?: number
  /** Бюджет памяти для направлений всех полей в первичном снимке. */
  readonly flowFieldSnapshotBudgetBytes?: number
  readonly timer?: Partial<SimulationWorkerTimer>
}

export interface SimulationWorkerRuntimeConfig {
  readonly postMessage: (
    message: WorkerToControllerMessage,
    transferables?: Transferable[],
  ) => void
  readonly options?: SimulationWorkerRuntimeOptions
  /** Место подключения будущих аналитики и записи на каждом шаге. */
  readonly hooks?: SimulationStepHooks
}

interface ActiveRun {
  readonly runId: string
  readonly launch: SimulationLaunchSnapshot
  readonly simulation: SimulationRun
  iterator: Generator<SimulationPreparationProgress, void, void> | null
  status: SimulationRunStatus
  speed: SimulationSpeed
  renderEnabled: boolean
  pauseRequested: boolean
  accumulatorSeconds: number
  lastTickAt: number
  lastSnapshotSentAt: number
  nextSequence: number
  inFlight: Set<number>
  snapshotDirty: boolean
  recordingFinalization: Promise<void> | null
}

const DEFAULT_SNAPSHOT_INTERVAL_MS = 1000 / 30
const DEFAULT_MAX_STEPS_PER_SLICE = 64
const DEFAULT_SLICE_BUDGET_MS = 8
const DEFAULT_MAX_PREPARATION_STEPS_PER_SLICE = 4

function defaultTimer(): SimulationWorkerTimer {
  return {
    setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
    clearTimeout: (handle) => clearTimeout(handle),
    now: () =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now(),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function failedLaunchValidation(message: string): SimulationLaunchValidation {
  return Object.freeze({
    ready: false,
    diagnostics: Object.freeze([]),
    issues: Object.freeze([
      Object.freeze({ code: 'INVALID_DATA', message }),
    ]),
    missingGroupIds: Object.freeze([]),
  })
}

function typedArrayBuffers(state: {
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
  readonly active: Uint8Array
}): Transferable[] {
  return [
    state.x.buffer as ArrayBuffer,
    state.y.buffer as ArrayBuffer,
    state.vx.buffer as ArrayBuffer,
    state.vy.buffer as ArrayBuffer,
    state.active.buffer as ArrayBuffer,
  ]
}

/**
 * Последовательный рантайм Dedicated Web Worker: обрабатывает команды между
 * ограниченными порциями подготовки и расчёта, защищает от устаревших
 * сообщений и передаёт копии снимков через transferable-буферы.
 */
export class SimulationWorkerRuntime {
  private readonly postMessage: SimulationWorkerRuntimeConfig['postMessage']
  private readonly hooks: SimulationStepHooks | undefined
  private readonly timer: SimulationWorkerTimer
  private readonly maxInFlightSnapshots: number
  private readonly snapshotIntervalMs: number
  private readonly maxStepsPerSlice: number
  private readonly sliceBudgetMs: number
  private readonly maxPreparationStepsPerSlice: number
  private readonly flowFieldSnapshotBudgetBytes: number

  private run: ActiveRun | null = null
  private timerHandle: ReturnType<typeof setTimeout> | null = null
  private timerToken = 0
  private disposed = false

  constructor(config: SimulationWorkerRuntimeConfig) {
    this.postMessage = config.postMessage
    this.hooks = config.hooks
    const fallback = defaultTimer()
    const provided = config.options?.timer
    this.timer = {
      setTimeout: provided?.setTimeout
        ? provided.setTimeout.bind(provided)
        : fallback.setTimeout,
      clearTimeout: provided?.clearTimeout
        ? provided.clearTimeout.bind(provided)
        : fallback.clearTimeout,
      now: provided?.now ? provided.now.bind(provided) : fallback.now,
    }
    const options = config.options ?? {}
    this.maxInFlightSnapshots = Math.max(
      1,
      Math.floor(options.maxInFlightSnapshots ?? 1),
    )
    this.snapshotIntervalMs = Math.max(
      0,
      options.snapshotIntervalMs ?? DEFAULT_SNAPSHOT_INTERVAL_MS,
    )
    this.maxStepsPerSlice = Math.max(
      1,
      Math.floor(options.maxStepsPerSlice ?? DEFAULT_MAX_STEPS_PER_SLICE),
    )
    this.sliceBudgetMs = Math.max(
      0,
      options.sliceBudgetMs ?? DEFAULT_SLICE_BUDGET_MS,
    )
    this.maxPreparationStepsPerSlice = Math.max(
      1,
      Math.floor(
        options.maxPreparationStepsPerSlice ??
          DEFAULT_MAX_PREPARATION_STEPS_PER_SLICE,
      ),
    )
    const budget = options.flowFieldSnapshotBudgetBytes
    this.flowFieldSnapshotBudgetBytes =
      budget !== undefined && Number.isFinite(budget) && budget >= 0
        ? Math.floor(budget)
        : DEFAULT_FLOW_FIELD_VIEW_BUDGET_BYTES
  }

  get currentStatus(): SimulationRunStatus {
    return this.run?.status ?? 'idle'
  }

  handleMessage(raw: unknown): void {
    if (this.disposed) return
    if (!raw || typeof raw !== 'object') {
      this.emitError(
        null,
        undefined,
        'INVALID_MESSAGE',
        'Сообщение Worker должно быть объектом',
      )
      return
    }
    const message = raw as Record<string, unknown>
    if (message.protocolVersion !== SIMULATION_PROTOCOL_VERSION) {
      this.emitError(
        typeof message.runId === 'string' ? message.runId : null,
        typeof message.requestId === 'string' ? message.requestId : undefined,
        'UNSUPPORTED_PROTOCOL',
        `Поддерживается только версия протокола ${SIMULATION_PROTOCOL_VERSION}`,
      )
      return
    }
    if (typeof message.kind !== 'string') {
      this.emitError(null, undefined, 'INVALID_MESSAGE', 'Не указан тип сообщения')
      return
    }
    switch (message.kind as ControllerToWorkerMessage['kind']) {
      case 'launch':
        this.handleLaunch(raw as ControllerToWorkerMessage & { kind: 'launch' })
        return
      case 'cancelPreparation':
        this.handleCancelPreparation(
          raw as ControllerToWorkerMessage & { kind: 'cancelPreparation' },
        )
        return
      case 'pause':
        this.handlePause(raw as ControllerToWorkerMessage & { kind: 'pause' })
        return
      case 'resume':
        this.handleResume(raw as ControllerToWorkerMessage & { kind: 'resume' })
        return
      case 'reset':
        this.handleReset(raw as ControllerToWorkerMessage & { kind: 'reset' })
        return
      case 'setSpeed':
        this.handleSetSpeed(
          raw as ControllerToWorkerMessage & { kind: 'setSpeed' },
        )
        return
      case 'selectAgent':
        this.handleSelectAgent(
          raw as ControllerToWorkerMessage & { kind: 'selectAgent' },
        )
        return
      case 'requestSnapshot':
        this.handleRequestSnapshot(
          raw as ControllerToWorkerMessage & { kind: 'requestSnapshot' },
        )
        return
      case 'upsertZone':
        this.handleUpsertZone(
          raw as ControllerToWorkerMessage & { kind: 'upsertZone' },
        )
        return
      case 'deleteZone':
        this.handleDeleteZone(
          raw as ControllerToWorkerMessage & { kind: 'deleteZone' },
        )
        return
      case 'requestAnalytics':
        this.handleRequestAnalytics(
          raw as ControllerToWorkerMessage & { kind: 'requestAnalytics' },
        )
        return
      case 'requestResearchReport':
        this.handleResearchReport(message.runId, message.requestId)
        return
      case 'requestAnalyticsReport':
        this.handleRequestAnalyticsReport(
          raw as ControllerToWorkerMessage & {
            kind: 'requestAnalyticsReport'
          },
        )
        return
      case 'exportRecording':
        this.handleExportRecording(
          raw as ControllerToWorkerMessage & { kind: 'exportRecording' },
        )
        return
      case 'requestFlowField':
        this.handleRequestFlowField(
          raw as ControllerToWorkerMessage & { kind: 'requestFlowField' },
        )
        return
      case 'ackSnapshot':
        this.handleAckSnapshot(
          raw as ControllerToWorkerMessage & { kind: 'ackSnapshot' },
        )
        return
      default:
        this.emitError(
          typeof message.runId === 'string' ? message.runId : null,
          typeof message.requestId === 'string' ? message.requestId : undefined,
          'INVALID_MESSAGE',
          `Неизвестный тип сообщения: ${String(message.kind)}`,
        )
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearTimer()
    this.run = null
  }

  private handleLaunch(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
    readonly input?: unknown
  }): void {
    const runId = typeof message.runId === 'string' ? message.runId : ''
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    if (runId.length === 0) {
      this.emitError(
        null,
        requestId,
        'INVALID_MESSAGE',
        'Для запуска требуется непустой runId',
      )
      return
    }

    let snapshotResult: ReturnType<typeof createSimulationLaunchSnapshot>
    try {
      snapshotResult = createSimulationLaunchSnapshot(
        message.input as Parameters<
          typeof createSimulationLaunchSnapshot
        >[0],
      )
    } catch (error) {
      const validation = failedLaunchValidation(errorMessage(error))
      this.emitLaunchRejected(runId, requestId, validation)
      return
    }
    if (!snapshotResult.ok) {
      this.emitLaunchRejected(runId, requestId, snapshotResult.validation)
      return
    }

    let simulation: SimulationRun
    try {
      simulation = new SimulationRun(snapshotResult.snapshot, {
        hooks: this.hooks,
      })
    } catch (error) {
      const validation = failedLaunchValidation(errorMessage(error))
      this.emitLaunchRejected(runId, requestId, validation)
      return
    }

    this.clearTimer()
    const now = this.timer.now()
    const run: ActiveRun = {
      runId,
      launch: snapshotResult.snapshot,
      simulation,
      iterator: null,
      status: 'preparing',
      speed: 1,
      renderEnabled: snapshotResult.snapshot.renderEnabled,
      pauseRequested: false,
      accumulatorSeconds: 0,
      lastTickAt: now,
      lastSnapshotSentAt: now,
      nextSequence: 0,
      inFlight: new Set(),
      snapshotDirty: false,
      recordingFinalization: null,
    }
    this.run = run
    this.emitCommandResult(runId, requestId, 'launch', true, 'preparing')
    this.scheduleTimer(run, 'prep', 0, () => this.runPreparationSlice(run))
  }

  private emitLaunchRejected(
    runId: string,
    requestId: string | undefined,
    validation: SimulationLaunchValidation,
  ): void {
    this.emit({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'launchRejected',
      runId,
      ...(requestId !== undefined ? { requestId } : {}),
      validation,
    })
    this.emitCommandResult(
      runId,
      requestId,
      'launch',
      false,
      this.currentStatus,
      'LAUNCH_REJECTED',
      'Запуск не прошёл проверку',
    )
  }

  private runPreparationSlice(run: ActiveRun): void {
    if (!this.isCurrent(run) || run.status !== 'preparing') return
    try {
      if (!run.iterator) {
        run.iterator = run.simulation.prepare()
      }
      const started = this.timer.now()
      let steps = 0
      let latestProgress: SimulationPreparationProgress | null = null
      let done = false
      while (steps < this.maxPreparationStepsPerSlice) {
        const next = run.iterator.next()
        if (next.done) {
          done = true
          break
        }
        latestProgress = next.value
        steps += 1
        if (this.timer.now() - started >= this.sliceBudgetMs) break
      }
      if (latestProgress) {
        const progressMessage: PreparationProgressMessage = {
          protocolVersion: SIMULATION_PROTOCOL_VERSION,
          kind: 'preparationProgress',
          runId: run.runId,
          status: 'preparing',
          progress: latestProgress,
        }
        this.emit(progressMessage)
      }
      if (!this.isCurrent(run) || run.status !== 'preparing') return
      if (done) {
        run.iterator = null
        this.finalizePreparation(run)
        return
      }
      this.scheduleTimer(run, 'prep', 0, () =>
        this.runPreparationSlice(run),
      )
    } catch (error) {
      this.failRun(run, 'PREPARATION_FAILED', errorMessage(error))
    }
  }

  private finalizePreparation(
    run: ActiveRun,
    forcePaused = false,
    emitAnalytics = true,
  ): boolean {
    if (!this.isCurrent(run)) return false
    try {
      const completed = run.simulation.isCompleted
      run.status = forcePaused
        ? 'paused'
        : completed
          ? 'completed'
          : run.pauseRequested
            ? 'paused'
            : 'running'
      const snapshotStatus = run.status as SimulationSnapshotStatus
      const preparedMessage: PreparedMessage = {
        protocolVersion: SIMULATION_PROTOCOL_VERSION,
        kind: 'prepared',
        runId: run.runId,
        status: snapshotStatus,
        appliedSettings: run.simulation.appliedSettings,
        agents: run.simulation.agentDescriptors,
        period: run.simulation.launch.period,
        seed: run.simulation.appliedSettings.seed,
        pointIds: run.simulation.launch.map.points.map((point) => point.id),
        goalPointIds: run.simulation.preparedGoalPointIds,
        unreachableGoalIds: run.simulation.unreachableGoalIds,
        unreachableGoalCount: run.simulation.unreachableGoalCount,
        recordingIntervalSeconds: run.simulation.recordingIntervalSeconds,
      }
      this.emit(preparedMessage)
      this.requestSnapshot(run, true)
      if (emitAnalytics) this.emitZoneAnalytics(run)
      this.emitFlowFieldSnapshot(run)
      if (run.status === 'completed') {
        this.startRecordingFinalization(run)
      }
      if (run.status === 'running') {
        run.lastTickAt = this.timer.now()
        run.accumulatorSeconds = 0
        if (run.renderEnabled) {
          this.scheduleNextTick(
            run,
            (run.simulation.stepSeconds / run.speed) * 1000,
          )
        } else {
          this.scheduleHeadlessSlice(run)
        }
      }
      return true
    } catch (error) {
      this.failRun(run, 'PREPARATION_FAILED', errorMessage(error))
      return false
    }
  }

  private handleCancelPreparation(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'cancelPreparation',
    )
    if (!run) return
    if (run.status !== 'preparing') {
      this.emitCommandResult(
        run.runId,
        requestId,
        'cancelPreparation',
        false,
        run.status,
        'NOT_PREPARING',
        'Подготовка не выполняется',
      )
      return
    }
    this.clearTimer()
    run.iterator = null
    run.status = 'cancelled'
    run.pauseRequested = false
    run.snapshotDirty = false
    this.emitCommandResult(
      run.runId,
      requestId,
      'cancelPreparation',
      true,
      'cancelled',
    )
  }

  private handlePause(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(message.runId, requestId, 'pause')
    if (!run) return
    if (run.status === 'preparing') {
      run.pauseRequested = true
      this.emitCommandResult(
        run.runId,
        requestId,
        'pause',
        true,
        'preparing',
      )
      return
    }
    if (run.status === 'running') {
      this.clearTimer()
      run.accumulatorSeconds = 0
      run.status = 'paused'
      this.emitCommandResult(run.runId, requestId, 'pause', true, 'paused')
      this.requestSnapshot(run, true)
      this.emitZoneAnalytics(run, requestId)
      return
    }
    if (run.status === 'paused') {
      this.emitCommandResult(run.runId, requestId, 'pause', true, 'paused')
      this.emitZoneAnalytics(run, requestId)
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'pause',
      false,
      run.status,
      run.status === 'completed' ? 'RUN_COMPLETED' : 'NOT_RUNNING',
      'Расчёт не выполняется',
    )
  }

  private handleResume(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(message.runId, requestId, 'resume')
    if (!run) return
    if (run.status === 'preparing') {
      run.pauseRequested = false
      this.emitCommandResult(
        run.runId,
        requestId,
        'resume',
        true,
        'preparing',
      )
      return
    }
    if (run.status === 'paused') {
      run.status = 'running'
      run.accumulatorSeconds = 0
      run.lastTickAt = this.timer.now()
      this.emitCommandResult(run.runId, requestId, 'resume', true, 'running')
      this.requestSnapshot(run, true)
      if (run.renderEnabled) {
        this.scheduleNextTick(
          run,
          (run.simulation.stepSeconds / run.speed) * 1000,
        )
      } else {
        this.scheduleHeadlessSlice(run)
      }
      return
    }
    if (run.status === 'running') {
      this.emitCommandResult(run.runId, requestId, 'resume', true, 'running')
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'resume',
      false,
      run.status,
      run.status === 'completed' ? 'RUN_COMPLETED' : 'NOT_PAUSED',
      'Расчёт нельзя продолжить',
    )
  }

  private handleReset(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(message.runId, requestId, 'reset')
    if (!run) return
    if (run.status === 'preparing') {
      this.clearTimer()
      run.iterator = null
      run.snapshotDirty = false
      if (run.simulation.isPrepared) {
        // Прогресс complete уже означает готовое ядро: не запускаем
        // подготовку повторно, сразу переводим тот же запуск в paused.
        run.pauseRequested = false
        run.accumulatorSeconds = 0
        if (this.finalizePreparation(run, true, false)) {
          this.emitCommandResult(
            run.runId,
            requestId,
            'reset',
            true,
            'paused',
          )
          this.emitZoneAnalytics(run, requestId)
        }
        return
      }
      run.pauseRequested = true
      this.emitCommandResult(
        run.runId,
        requestId,
        'reset',
        true,
        'preparing',
      )
      this.scheduleTimer(run, 'prep', 0, () =>
        this.runPreparationSlice(run),
      )
      return
    }
    if (
      run.status === 'running' ||
      run.status === 'paused' ||
      run.status === 'completed'
    ) {
      this.clearTimer()
      try {
        run.simulation.reset()
      } catch (error) {
        this.failRun(run, 'RESET_FAILED', errorMessage(error))
        return
      }
      run.accumulatorSeconds = 0
      run.pauseRequested = false
      run.status = 'paused'
      run.snapshotDirty = false
      run.recordingFinalization = null
      this.emitCommandResult(run.runId, requestId, 'reset', true, 'paused')
      this.requestSnapshot(run, true)
      this.emitZoneAnalytics(run, requestId)
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'reset',
      false,
      run.status,
      'NOT_RESETTABLE',
      'Расчёт нельзя сбросить в текущем состоянии',
    )
  }

  private handleSetSpeed(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
    readonly speed?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(message.runId, requestId, 'setSpeed')
    if (!run) return
    if (!isSimulationSpeed(message.speed)) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'setSpeed',
        false,
        run.status,
        'UNSUPPORTED_SPEED',
        `Допустимые скорости: ${SIMULATION_SPEEDS.join(', ')}`,
      )
      return
    }
    if (run.status === 'running') {
      if (run.renderEnabled) {
        const now = this.timer.now()
        const elapsedMs = Math.max(0, now - run.lastTickAt)
        run.accumulatorSeconds += (elapsedMs / 1000) * run.speed
        run.lastTickAt = now
        run.speed = message.speed
        this.clearTimer()
        const dt = run.simulation.stepSeconds
        const due = run.accumulatorSeconds + 1e-12 >= dt
        const delayMs = due
          ? 0
          : Math.max(0, ((dt - run.accumulatorSeconds) / run.speed) * 1000)
        this.scheduleNextTick(run, delayMs)
      } else {
        // В режиме без рендера множитель не управляет темпом: расчёт идёт
        // максимально быстро ограниченными порциями.
        run.speed = message.speed
      }
    } else {
      run.speed = message.speed
    }
    this.emitCommandResult(run.runId, requestId, 'setSpeed', true, run.status)
    this.requestSnapshot(run, true)
  }

  private handleSelectAgent(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
    readonly agentId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'selectAgent',
    )
    if (!run) return
    if (!this.isSnapshotStatus(run.status)) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'selectAgent',
        false,
        run.status,
        'NOT_READY',
        'Выбор агента доступен после подготовки расчёта',
      )
      return
    }
    const agentId =
      message.agentId === null
        ? null
        : typeof message.agentId === 'string'
          ? message.agentId
          : undefined
    if (agentId === undefined) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'selectAgent',
        false,
        run.status,
        'INVALID_MESSAGE',
        'agentId должен быть строкой или null',
      )
      return
    }
    try {
      run.simulation.selectAgent(agentId)
    } catch (error) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'selectAgent',
        false,
        run.status,
        'UNKNOWN_AGENT',
        errorMessage(error),
      )
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'selectAgent',
      true,
      run.status,
    )
    this.requestSnapshot(run, true)
  }

  private handleRequestSnapshot(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'requestSnapshot',
    )
    if (!run) return
    if (!this.isSnapshotStatus(run.status)) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestSnapshot',
        false,
        run.status,
        'NOT_READY',
        'Снимок доступен после подготовки расчёта',
      )
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'requestSnapshot',
      true,
      run.status,
    )
    this.requestSnapshot(run, true)
  }

  private handleUpsertZone(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
    readonly zone?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'upsertZone',
    )
    if (!run) return
    if (run.status !== 'paused') {
      this.emitCommandResult(
        run.runId,
        requestId,
        'upsertZone',
        false,
        run.status,
        'NOT_PAUSED',
        'Редактирование зон доступно только на паузе',
      )
      return
    }
    const parsed = parseSimulationZoneConfig(message.zone)
    if (!parsed.ok) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'upsertZone',
        false,
        run.status,
        'INVALID_ZONE',
        parsed.issues[0]?.message ?? 'Некорректная конфигурация зоны',
      )
      return
    }
    try {
      run.simulation.upsertAnalyticsZone(parsed.config)
    } catch (error) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'upsertZone',
        false,
        run.status,
        'INVALID_ZONE',
        errorMessage(error),
      )
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'upsertZone',
      true,
      run.status,
    )
    this.emitZoneAnalytics(run, requestId)
  }

  private handleDeleteZone(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
    readonly zoneId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'deleteZone',
    )
    if (!run) return
    if (run.status !== 'paused') {
      this.emitCommandResult(
        run.runId,
        requestId,
        'deleteZone',
        false,
        run.status,
        'NOT_PAUSED',
        'Удаление зон доступно только на паузе',
      )
      return
    }
    if (!isValidSimulationZoneId(message.zoneId)) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'deleteZone',
        false,
        run.status,
        'INVALID_ZONE',
        'Идентификатор зоны должен быть непустой строкой',
      )
      return
    }
    if (!run.simulation.removeAnalyticsZone(message.zoneId)) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'deleteZone',
        false,
        run.status,
        'ZONE_NOT_FOUND',
        `Зона «${message.zoneId}» не найдена`,
      )
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'deleteZone',
      true,
      run.status,
    )
    this.emitZoneAnalytics(run, requestId)
  }

  private handleRequestAnalytics(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'requestAnalytics',
    )
    if (!run) return
    if (run.status !== 'paused' && run.status !== 'completed') {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestAnalytics',
        false,
        run.status,
        'NOT_PAUSED',
        'Сводки аналитики доступны на паузе или после завершения',
      )
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'requestAnalytics',
      true,
      run.status,
    )
    this.emitZoneAnalytics(run, requestId)
  }

  private handleResearchReport(runId: unknown, id: unknown): void {
    const requestId = typeof id === 'string' ? id : undefined
    const command = 'requestResearchReport'
    const run = this.resolveRunForCommand(runId, requestId, command)
    if (!run) return
    if (run.status !== 'paused' && run.status !== 'completed') {
      this.emitCommandResult(
        run.runId, requestId, command, false, run.status, 'NOT_PAUSED',
        'Статистика переходов доступна на паузе или после завершения',
      )
      return
    }
    try {
      this.emit({
        protocolVersion: SIMULATION_PROTOCOL_VERSION,
        kind: 'commandResult',
        runId: run.runId,
        ...(requestId !== undefined ? { requestId } : {}),
        command,
        ok: true,
        status: run.status,
        researchReport: run.simulation.getResearchReport(),
      })
    } catch (error) {
      this.emitCommandResult(
        run.runId, requestId, command, false, run.status,
        'RESEARCH_REPORT_FAILED', errorMessage(error),
      )
    }
  }

  private handleRequestAnalyticsReport(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
    readonly meta?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'requestAnalyticsReport',
    )
    if (!run) return
    if (run.status !== 'paused' && run.status !== 'completed') {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestAnalyticsReport',
        false,
        run.status,
        'NOT_PAUSED',
        'Отчёт аналитики доступен на паузе или после завершения',
      )
      return
    }
    const metaParsed = parseSimulationAnalyticsReportMeta(message.meta)
    if (!metaParsed.ok) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestAnalyticsReport',
        false,
        run.status,
        'INVALID_REPORT_META',
        metaParsed.message,
      )
      return
    }
    let report: ReturnType<SimulationRun['buildAnalyticsReport']>
    let json: string
    try {
      report = run.simulation.buildAnalyticsReport(metaParsed.meta)
      json = serializeExchangeDocument(createAnalyticsDocument(report))
    } catch (error) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestAnalyticsReport',
        false,
        run.status,
        'REPORT_FAILED',
        errorMessage(error),
      )
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'requestAnalyticsReport',
      true,
      run.status,
    )
    const reportMessage: AnalyticsReportMessage = {
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'analyticsReport',
      runId: run.runId,
      ...(requestId !== undefined ? { requestId } : {}),
      status: run.status,
      modelTimeMs: run.simulation.modelTimeMs,
      report,
      json,
    }
    this.emit(reportMessage)
  }

  private emitFlowFieldSnapshot(run: ActiveRun): void {
    if (!this.isCurrent(run)) return
    try {
      const snapshot = run.simulation.createFlowFieldViewSnapshot(
        run.runId,
        this.flowFieldSnapshotBudgetBytes,
      )
      const transferables: Transferable[] = []
      for (const field of snapshot.fields) {
        if (field.directions instanceof Uint8Array) {
          transferables.push(field.directions.buffer as ArrayBuffer)
        }
      }
      const message: FlowFieldsMessage = {
        protocolVersion: SIMULATION_PROTOCOL_VERSION,
        kind: 'flowFields',
        runId: run.runId,
        snapshot,
      }
      this.emit(message, transferables)
    } catch {
      // Снимок полей не должен мешать основному расчёту.
    }
  }

  private handleRequestFlowField(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
    readonly goalPointId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'requestFlowField',
    )
    if (!run) return
    if (!this.isSnapshotStatus(run.status)) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestFlowField',
        false,
        run.status,
        'NOT_READY',
        'Поля направлений доступны после подготовки расчёта',
      )
      return
    }
    if (
      typeof message.goalPointId !== 'string' ||
      message.goalPointId.length === 0
    ) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestFlowField',
        false,
        run.status,
        'INVALID_MESSAGE',
        'goalPointId должен быть непустой строкой',
      )
      return
    }
    let field: ReturnType<SimulationRun['getFlowFieldViewField']>
    try {
      field = run.simulation.getFlowFieldViewField(message.goalPointId)
    } catch (error) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestFlowField',
        false,
        run.status,
        'FLOW_FIELD_FAILED',
        errorMessage(error),
      )
      return
    }
    if (!field) {
      this.emitCommandResult(
        run.runId,
        requestId,
        'requestFlowField',
        false,
        run.status,
        'FLOW_FIELD_NOT_FOUND',
        `Поле для точки «${message.goalPointId}» не рассчитывалось`,
      )
      return
    }
    this.emitCommandResult(
      run.runId,
      requestId,
      'requestFlowField',
      true,
      run.status,
    )
    const transferables: Transferable[] = []
    if (field.directions instanceof Uint8Array) {
      transferables.push(field.directions.buffer as ArrayBuffer)
    }
    const response: FlowFieldMessage = {
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'flowField',
      runId: run.runId,
      ...(requestId !== undefined ? { requestId } : {}),
      field,
    }
    this.emit(response, transferables)
  }

  private handleExportRecording(message: {
    readonly runId?: unknown
    readonly requestId?: unknown
  }): void {
    const requestId =
      typeof message.requestId === 'string' ? message.requestId : undefined
    const run = this.resolveRunForCommand(
      message.runId,
      requestId,
      'exportRecording',
    )
    if (!run) return
    if (run.status !== 'paused' && run.status !== 'completed') {
      this.emitCommandResult(
        run.runId,
        requestId,
        'exportRecording',
        false,
        run.status,
        'NOT_PAUSED_OR_COMPLETED',
        'Экспорт записи доступен на паузе или после завершения',
      )
      return
    }
    const simulation = run.simulation
    const token = simulation.recordingToken
    const statusAtRequest = run.status
    const modelTimeAtRequest = simulation.modelTimeMs
    void (async () => {
      try {
        if (statusAtRequest === 'completed') {
          await this.startRecordingFinalization(run).catch(() => undefined)
        }
        const bytes = await simulation.exportRecording()
        if (this.disposed) return
        if (!this.isCurrent(run)) return
        if (simulation.recordingToken !== token) {
          this.emitCommandResult(
            run.runId,
            requestId,
            'exportRecording',
            false,
            run.status,
            'RECORDING_CHANGED',
            'Запись была сброшена или заменена',
          )
          return
        }
        const copy = bytes.slice()
        const buffer = copy.buffer as ArrayBuffer
        this.emitCommandResult(
          run.runId,
          requestId,
          'exportRecording',
          true,
          statusAtRequest,
        )
        const exportMessage: RecordingExportMessage = {
          protocolVersion: SIMULATION_PROTOCOL_VERSION,
          kind: 'recordingExport',
          runId: run.runId,
          ...(requestId !== undefined ? { requestId } : {}),
          status: statusAtRequest,
          modelTimeMs: modelTimeAtRequest,
          bytes: buffer,
          finalized: simulation.isRecordingFinalized,
          snapshotCount: simulation.recordingSnapshotCount,
          intervalSeconds: simulation.recordingIntervalSeconds,
        }
        this.emit(exportMessage, [buffer])
      } catch (error) {
        if (this.disposed) return
        if (!this.isCurrent(run)) return
        if (simulation.recordingToken !== token) {
          this.emitCommandResult(
            run.runId,
            requestId,
            'exportRecording',
            false,
            run.status,
            'RECORDING_CHANGED',
            'Запись была сброшена или заменена',
          )
          return
        }
        this.emitCommandResult(
          run.runId,
          requestId,
          'exportRecording',
          false,
          run.status,
          'RECORDING_FAILED',
          errorMessage(error),
        )
      }
    })()
  }

  private startRecordingFinalization(run: ActiveRun): Promise<void> {
    if (run.recordingFinalization) return run.recordingFinalization
    const promise = run.simulation
      .finalizeRecording()
      .then(() => undefined)
      .catch(() => undefined)
    run.recordingFinalization = promise
    return promise
  }

  private emitZoneAnalytics(run: ActiveRun, requestId?: string): void {
    if (!this.isCurrent(run)) return
    const summaries = run.simulation.getAnalyticsSummaries()
    const message: ZoneAnalyticsMessage = {
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'zoneAnalytics',
      runId: run.runId,
      ...(requestId !== undefined ? { requestId } : {}),
      status: run.status,
      modelTimeMs: run.simulation.modelTimeMs,
      zones: summaries.map((summary) => summary.config),
      summaries,
    }
    this.emit(message)
  }

  private handleAckSnapshot(message: {
    readonly runId?: unknown
    readonly sequence?: unknown
  }): void {
    if (typeof message.runId !== 'string') return
    if (
      typeof message.sequence !== 'number' ||
      !Number.isSafeInteger(message.sequence)
    ) {
      return
    }
    const run = this.run
    if (!run || run.runId !== message.runId) return
    if (!run.inFlight.delete(message.sequence)) return
    if (run.snapshotDirty) {
      this.flushSnapshot(run)
    }
  }

  private requestSnapshot(run: ActiveRun, force: boolean): void {
    if (!this.isCurrent(run)) return
    if (!this.isSnapshotStatus(run.status)) return
    if (!force && !run.renderEnabled) return
    run.snapshotDirty = true
    this.flushSnapshot(run)
  }

  private flushSnapshot(run: ActiveRun): void {
    if (!this.isCurrent(run) || !run.snapshotDirty) return
    if (!this.isSnapshotStatus(run.status)) return
    if (run.inFlight.size >= this.maxInFlightSnapshots) return
    let captured: ReturnType<SimulationRun['captureStateSnapshot']>
    try {
      captured = run.simulation.captureStateSnapshot()
    } catch (error) {
      this.failRun(run, 'SNAPSHOT_FAILED', errorMessage(error))
      return
    }
    run.snapshotDirty = false
    run.nextSequence += 1
    const sequence = run.nextSequence
    const message: SnapshotMessage = {
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'snapshot',
      runId: run.runId,
      sequence,
      status: run.status as SimulationSnapshotStatus,
      step: captured.step,
      modelTimeMs: captured.modelTimeMs,
      elapsedSeconds: captured.elapsedSeconds,
      periodStartMs: captured.periodStartMs,
      periodEndMs: captured.periodEndMs,
      seed: run.simulation.appliedSettings.seed,
      speed: run.speed,
      count: captured.count,
      x: captured.state.x,
      y: captured.state.y,
      vx: captured.state.vx,
      vy: captured.state.vy,
      active: captured.state.active,
      goalPointIds: captured.goalPointIds,
      points: captured.points,
      unreachableCount: captured.unreachableCount,
      unreachableAgentIds: captured.unreachableAgentIds,
      unreachableGoalCount: captured.unreachableGoalCount,
      selectedAgent: captured.selectedAgent,
      renderEnabled: run.renderEnabled,
    }
    run.inFlight.add(sequence)
    run.lastSnapshotSentAt = this.timer.now()
    this.emit(message, typedArrayBuffers(captured.state))
  }

  private scheduleNextTick(run: ActiveRun, delayMs: number): void {
    if (!this.isCurrent(run) || run.status !== 'running') return
    this.scheduleTimer(run, 'tick', delayMs, () => this.runTick(run))
  }

  private scheduleHeadlessSlice(run: ActiveRun): void {
    if (!this.isCurrent(run) || run.status !== 'running') return
    if (run.renderEnabled) return
    this.scheduleTimer(run, 'tick', 0, () => this.runHeadlessSlice(run))
  }

  private runHeadlessSlice(run: ActiveRun): void {
    if (!this.isCurrent(run) || run.status !== 'running') return
    if (run.renderEnabled) return
    try {
      const started = this.timer.now()
      let steps = 0
      while (
        this.isCurrent(run) &&
        run.status === 'running' &&
        !run.simulation.isCompleted &&
        steps < this.maxStepsPerSlice
      ) {
        run.simulation.step()
        steps += 1
        if (this.timer.now() - started >= this.sliceBudgetMs) break
      }
      if (!this.isCurrent(run) || run.status !== 'running') return
      if (run.simulation.isCompleted) {
        run.status = 'completed'
        run.accumulatorSeconds = 0
        run.lastTickAt = this.timer.now()
        this.startRecordingFinalization(run)
        this.requestSnapshot(run, true)
        this.emitZoneAnalytics(run)
        return
      }
      // setTimeout(0) уступает event loop между порциями: пауза, сброс и
      // новые команды обрабатываются без ожидания модельного интервала.
      this.scheduleHeadlessSlice(run)
    } catch (error) {
      this.failRun(run, 'STEP_FAILED', errorMessage(error))
    }
  }

  private runTick(run: ActiveRun): void {
    if (!this.isCurrent(run) || run.status !== 'running') return
    try {
      const now = this.timer.now()
      const deltaMs = Math.max(0, now - run.lastTickAt)
      run.lastTickAt = now
      run.accumulatorSeconds += (deltaMs / 1000) * run.speed
      const dt = run.simulation.stepSeconds
      const started = this.timer.now()
      let steps = 0
      while (
        !run.simulation.isCompleted &&
        run.accumulatorSeconds + 1e-12 >= dt &&
        steps < this.maxStepsPerSlice
      ) {
        run.simulation.step()
        run.accumulatorSeconds -= dt
        if (
          run.accumulatorSeconds < 0 &&
          run.accumulatorSeconds > -1e-9
        ) {
          run.accumulatorSeconds = 0
        }
        steps += 1
        if (this.timer.now() - started >= this.sliceBudgetMs) break
      }
      const after = this.timer.now()
      if (
        steps > 0 &&
        run.renderEnabled &&
        after - run.lastSnapshotSentAt >= this.snapshotIntervalMs
      ) {
        this.requestSnapshot(run, false)
      }
      if (run.simulation.isCompleted) {
        run.status = 'completed'
        run.accumulatorSeconds = 0
        this.startRecordingFinalization(run)
        this.requestSnapshot(run, true)
        this.emitZoneAnalytics(run)
        return
      }
      const due = run.accumulatorSeconds + 1e-12 >= dt
      const delayMs = due
        ? 0
        : Math.max(0, ((dt - run.accumulatorSeconds) / run.speed) * 1000)
      this.scheduleNextTick(run, delayMs)
    } catch (error) {
      this.failRun(run, 'STEP_FAILED', errorMessage(error))
    }
  }

  private resolveRunForCommand(
    runId: unknown,
    requestId: string | undefined,
    command: SimulationCommandKind,
  ): ActiveRun | null {
    if (typeof runId !== 'string' || runId.length === 0) {
      this.emitError(
        null,
        requestId,
        'INVALID_MESSAGE',
        'Команда должна содержать непустой runId',
      )
      return null
    }
    const run = this.run
    if (!run || run.runId !== runId) {
      this.emitCommandResult(
        runId,
        requestId,
        command,
        false,
        this.currentStatus,
        'STALE_RUN',
        'Команда относится к устаревшему запуску',
      )
      return null
    }
    return run
  }

  private isCurrent(run: ActiveRun): boolean {
    return this.run === run
  }

  private isSnapshotStatus(
    status: SimulationRunStatus,
  ): status is SimulationSnapshotStatus {
    return (
      status === 'running' || status === 'paused' || status === 'completed'
    )
  }

  private failRun(run: ActiveRun, code: string, message: string): void {
    if (this.run !== run) return
    this.clearTimer()
    run.iterator = null
    run.status = 'failed'
    run.snapshotDirty = false
    this.emitError(run.runId, undefined, code, message, 'failed')
  }

  private scheduleTimer(
    run: ActiveRun,
    kind: 'prep' | 'tick',
    delayMs: number,
    action: () => void,
  ): void {
    this.clearTimer()
    const token = ++this.timerToken
    this.timerHandle = this.timer.setTimeout(() => {
      if (this.disposed) return
      if (token !== this.timerToken) return
      this.timerHandle = null
      if (!this.isCurrent(run)) return
      if (kind === 'prep' && run.status !== 'preparing') return
      if (kind === 'tick' && run.status !== 'running') return
      action()
    }, Math.max(0, delayMs))
  }

  private clearTimer(): void {
    if (this.timerHandle !== null) {
      this.timer.clearTimeout(this.timerHandle)
      this.timerHandle = null
    }
    this.timerToken += 1
  }

  private emitCommandResult(
    runId: string | null,
    requestId: string | undefined,
    command: SimulationCommandKind,
    ok: boolean,
    status: SimulationRunStatus,
    code?: string,
    message?: string,
  ): void {
    const result: CommandResultMessage = {
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'commandResult',
      runId,
      ...(requestId !== undefined ? { requestId } : {}),
      command,
      ok,
      status,
      ...(code !== undefined ? { code } : {}),
      ...(message !== undefined ? { message } : {}),
    }
    this.emit(result)
  }

  private emitError(
    runId: string | null,
    requestId: string | undefined,
    code: string,
    message: string,
    status: SimulationRunStatus = this.currentStatus,
  ): void {
    const result: WorkerErrorMessage = {
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'error',
      runId,
      ...(requestId !== undefined ? { requestId } : {}),
      status,
      code,
      message,
    }
    this.emit(result)
  }

  private emit(
    message: WorkerToControllerMessage,
    transferables?: Transferable[],
  ): void {
    this.postMessage(message, transferables)
  }
}
