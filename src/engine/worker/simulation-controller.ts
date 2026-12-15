import {
  isSimulationSpeed,
  validateSimulationLaunch,
  type AppliedSimulationSettings,
  type SelectedAgentDetails,
  type SimulationAgentDescriptor,
  type SimulationAnalyticsReportMetaInput,
  type SimulationLaunchInput,
  type SimulationLaunchValidation,
  type SimulationPreparationProgress,
  type SimulationRunStatus,
  type SimulationSpeed,
} from '@/engine/core'
import type { ResearchReport } from '@/engine/research'
import type {
  ZoneAnalyticsConfig,
  ZoneAnalyticsSummary,
} from '@/engine/analytics'
import type { AnalyticsEntity } from '@/models/analytics'
import type { ExperimentPeriod } from '@/models/schedule'
import {
  FlowFieldViewCache,
  sharedFlowFieldViewCache,
} from '@/engine/flow-field-view/store'
import type {
  FlowFieldViewField,
  FlowFieldViewSnapshot,
} from '@/engine/flow-field-view/types'
import {
  SIMULATION_PROTOCOL_VERSION,
  isWorkerToControllerMessage,
  type AnalyticsReportMessage,
  type CommandResultMessage,
  type ControllerToWorkerMessage,
  type FlowFieldMessage,
  type FlowFieldsMessage,
  type LaunchRejectedMessage,
  type PreparedMessage,
  type PreparationProgressMessage,
  type RecordingExportMessage,
  type SimulationCommandKind,
  type SnapshotMessage,
  type WorkerErrorMessage,
  type ZoneAnalyticsMessage,
} from './protocol'

export interface SimulationWorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void
  terminate(): void
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent) => void,
  ): void
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void
}

export interface SimulationControllerOptions {
  readonly createWorker?: () => SimulationWorkerLike
  readonly worker?: SimulationWorkerLike
  readonly flowFieldCache?: FlowFieldViewCache
}

export function createSimulationWorker(): SimulationWorkerLike {
  return new Worker(new URL('./simulation.worker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as SimulationWorkerLike
}

export type ControllerLaunchResult =
  | { readonly ok: true; readonly runId: string }
  | { readonly ok: false; readonly validation: SimulationLaunchValidation }

export type SimulationCommandResult = Omit<
  CommandResultMessage,
  'protocolVersion' | 'runId' | 'requestId' | 'kind'
>

export interface SimulationAnalyticsView {
  readonly runId: string
  readonly status: SimulationRunStatus
  readonly modelTimeMs: number
  readonly zones: readonly ZoneAnalyticsConfig[]
  readonly summaries: readonly ZoneAnalyticsSummary[]
}

export interface SimulationAnalyticsReportView {
  readonly runId: string
  readonly status: SimulationRunStatus
  readonly modelTimeMs: number
  readonly report: AnalyticsEntity
  readonly json: string
}

export type SimulationAnalyticsReportResult =
  | {
      readonly ok: true
      readonly status: SimulationRunStatus
      readonly modelTimeMs: number
      readonly report: AnalyticsEntity
      readonly json: string
    }
  | {
      readonly ok: false
      readonly command: 'requestAnalyticsReport'
      readonly status: SimulationRunStatus
      readonly code?: string
      readonly message?: string
    }

export type SimulationRecordingExportResult =
  | {
      readonly ok: true
      readonly status: SimulationRunStatus
      readonly modelTimeMs: number
      readonly bytes: ArrayBuffer
      readonly finalized: boolean
      readonly snapshotCount: number
      readonly intervalSeconds: number
    }
  | {
      readonly ok: false
      readonly command: 'exportRecording'
      readonly status: SimulationRunStatus
      readonly code?: string
      readonly message?: string
    }

export type FlowFieldViewRequestResult =
  | {
      readonly ok: true
      readonly status: SimulationRunStatus
      readonly field: FlowFieldViewField
    }
  | {
      readonly ok: false
      readonly command: 'requestFlowField'
      readonly status: SimulationRunStatus
      readonly code?: string
      readonly message?: string
    }

export interface SimulationControllerState {
  readonly status: SimulationRunStatus
  readonly runId: string | null
  readonly speed: SimulationSpeed
  readonly progress: SimulationPreparationProgress | null
  readonly appliedSettings: AppliedSimulationSettings | null
  readonly agents: readonly SimulationAgentDescriptor[]
  readonly period: ExperimentPeriod | null
  readonly seed: number | null
  readonly goalPointIds: readonly string[]
  readonly unreachableGoalIds: readonly string[]
  readonly lastSnapshot: SnapshotMessage | null
  readonly validation: SimulationLaunchValidation | null
  readonly error: { readonly code: string; readonly message: string } | null
  readonly analytics: SimulationAnalyticsView | null
  readonly analyticsReport: SimulationAnalyticsReportView | null
  readonly recordingIntervalSeconds: number | null
  readonly flowFields: FlowFieldViewSnapshot | null
}

export type SimulationControllerEvent =
  | {
      readonly type: 'launchRejected'
      readonly runId: string | null
      readonly validation: SimulationLaunchValidation
    }
  | {
      readonly type: 'preparationProgress'
      readonly message: PreparationProgressMessage
    }
  | { readonly type: 'prepared'; readonly message: PreparedMessage }
  | { readonly type: 'snapshot'; readonly message: SnapshotMessage }
  | { readonly type: 'zoneAnalytics'; readonly message: ZoneAnalyticsMessage }
  | { readonly type: 'analyticsReport'; readonly message: AnalyticsReportMessage }
  | {
      readonly type: 'recordingExport'
      readonly message: RecordingExportMessage
    }
  | { readonly type: 'flowFields'; readonly message: FlowFieldsMessage }
  | { readonly type: 'flowField'; readonly message: FlowFieldMessage }
  | {
      readonly type: 'commandResult'
      readonly result: SimulationCommandResult
    }
  | {
      readonly type: 'error'
      readonly error: {
        readonly runId: string | null
        readonly code: string
        readonly message: string
        readonly status: SimulationRunStatus
      }
    }

export interface SimulationControllerSnapshotView {
  readonly snapshot: SnapshotMessage | null
  readonly selectedAgent: SelectedAgentDetails | null
}

interface PendingCommand {
  readonly runId: string
  readonly command: SimulationCommandKind
  readonly awaitAnalytics: boolean
  deferredResult?: SimulationCommandResult
  analyticsReady?: boolean
  resolve(result: SimulationCommandResult): void
}

interface PendingAnalyticsReport {
  readonly runId: string
  resolve(result: SimulationAnalyticsReportResult): void
}

interface PendingRecordingExport {
  readonly runId: string
  resolve(result: SimulationRecordingExportResult): void
}

interface PendingFlowFieldRequest {
  readonly runId: string
  resolve(result: FlowFieldViewRequestResult): void
}

interface PendingLaunch {
  readonly requestId: string
  readonly runId: string
  resolve(result: ControllerLaunchResult): void
}

function failedValidation(
  code: string,
  message: string,
): SimulationLaunchValidation {
  return Object.freeze({
    ready: false,
    diagnostics: Object.freeze([]),
    issues: Object.freeze([Object.freeze({ code, message })]),
    missingGroupIds: Object.freeze([]),
  })
}

const INITIAL_STATE: SimulationControllerState = Object.freeze({
  status: 'idle',
  runId: null,
  speed: 1,
  progress: null,
  appliedSettings: null,
  agents: Object.freeze([]),
  period: null,
  seed: null,
  goalPointIds: Object.freeze([]),
  unreachableGoalIds: Object.freeze([]),
  lastSnapshot: null,
  validation: null,
  error: null,
  analytics: null,
  analyticsReport: null,
  recordingIntervalSeconds: null,
  flowFields: null,
})

/**
 * Контроллер запуска для будущего UI: проверяет задание до отправки в Worker,
 * хранит последнее состояние, подтверждает полученные снимки и защищает UI от
 * устаревших ответов по runId, sequence и requestId.
 */
export class SimulationController {
  private readonly worker: SimulationWorkerLike
  private readonly ownsWorker: boolean
  private readonly flowFieldCache: FlowFieldViewCache
  private state: SimulationControllerState = INITIAL_STATE
  private readonly listeners = new Set<
    (event: SimulationControllerEvent) => void
  >()
  private readonly pendingCommands = new Map<string, PendingCommand>()
  private readonly pendingAnalyticsReports = new Map<
    string,
    PendingAnalyticsReport
  >()
  private readonly pendingRecordingExports = new Map<
    string,
    PendingRecordingExport
  >()
  private readonly pendingFlowFieldRequests = new Map<
    string,
    PendingFlowFieldRequest
  >()
  private pendingLaunch: PendingLaunch | null = null
  private runCounter = 0
  private requestCounter = 0
  private lastSnapshotSequence = 0
  private disposed = false

  constructor(options: SimulationControllerOptions = {}) {
    this.flowFieldCache = options.flowFieldCache ?? sharedFlowFieldViewCache
    if (options.worker) {
      this.worker = options.worker
      this.ownsWorker = false
    } else {
      this.worker = (options.createWorker ?? createSimulationWorker)()
      this.ownsWorker = true
    }
    this.worker.addEventListener('message', (event) => {
      this.handleMessage(event.data)
    })
    this.worker.addEventListener('error', (event) => {
      const message =
        event.message ||
        (event.error instanceof Error
          ? event.error.message
          : 'Ошибка Dedicated Web Worker')
      this.handleWorkerError(message)
    })
  }

  get status(): SimulationRunStatus {
    return this.state.status
  }

  get runId(): string | null {
    return this.state.runId
  }

  get speed(): SimulationSpeed {
    return this.state.speed
  }

  getState(): SimulationControllerState {
    return this.state
  }

  getAnalytics(): SimulationAnalyticsView | null {
    return this.state.analytics
  }

  getAnalyticsZones(): readonly ZoneAnalyticsConfig[] {
    return this.state.analytics?.zones ?? []
  }

  getAnalyticsSummaries(): readonly ZoneAnalyticsSummary[] {
    return this.state.analytics?.summaries ?? []
  }

  getLastSnapshot(): SimulationControllerSnapshotView {
    return {
      snapshot: this.state.lastSnapshot,
      selectedAgent: this.state.lastSnapshot?.selectedAgent ?? null,
    }
  }

  getFlowFieldCache(): FlowFieldViewCache {
    return this.flowFieldCache
  }

  /** Запрашивает у Worker направления выбранного рассчитанного поля. */
  requestFlowField(goalPointId: string): Promise<FlowFieldViewRequestResult> {
    const runId = this.state.runId
    if (this.disposed || !runId) {
      return Promise.resolve({
        ok: false,
        command: 'requestFlowField',
        status: this.disposed ? 'failed' : this.state.status,
        code: this.disposed ? 'DISPOSED' : 'NO_RUN',
        message: 'Нет активного запуска',
      })
    }
    const requestId = `cmd-${++this.requestCounter}`
    return new Promise<FlowFieldViewRequestResult>((resolve) => {
      this.pendingFlowFieldRequests.set(requestId, { runId, resolve })
      try {
        this.post({
          protocolVersion: SIMULATION_PROTOCOL_VERSION,
          kind: 'requestFlowField',
          runId,
          requestId,
          goalPointId,
        })
      } catch (error) {
        this.pendingFlowFieldRequests.delete(requestId)
        resolve({
          ok: false,
          command: 'requestFlowField',
          status: this.state.status,
          code: 'WORKER_ERROR',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    })
  }

  subscribe(listener: (event: SimulationControllerEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Проверяет задание и при успехе отправляет его в Worker. */
  launch(input: SimulationLaunchInput): Promise<ControllerLaunchResult> {
    if (this.disposed) {
      return Promise.resolve({
        ok: false,
        validation: failedValidation('DISPOSED', 'Контроллер остановлен'),
      })
    }
    let validation: SimulationLaunchValidation
    try {
      validation = validateSimulationLaunch(input)
    } catch (error) {
      validation = failedValidation(
        'INVALID_DATA',
        error instanceof Error ? error.message : String(error),
      )
    }
    if (!validation.ready) {
      this.state = { ...this.state, validation }
      this.emit({
        type: 'launchRejected',
        runId: null,
        validation,
      })
      return Promise.resolve({ ok: false, validation })
    }

    this.cancelPendingWork('SUPERSEDED', 'Запущен новый эксперимент')
    this.flowFieldCache.clear()
    const runId = `run-${++this.runCounter}`
    const requestId = `cmd-${++this.requestCounter}`
    this.lastSnapshotSequence = 0
    this.state = {
      ...INITIAL_STATE,
      status: 'preparing',
      runId,
    }
    return new Promise<ControllerLaunchResult>((resolve) => {
      this.pendingLaunch = { requestId, runId, resolve }
      try {
        this.post({
          protocolVersion: SIMULATION_PROTOCOL_VERSION,
          kind: 'launch',
          runId,
          requestId,
          input,
        })
      } catch (error) {
        this.pendingLaunch = null
        const failed = failedValidation(
          'WORKER_ERROR',
          error instanceof Error ? error.message : String(error),
        )
        this.state = {
          ...this.state,
          status: 'failed',
          validation: failed,
        }
        resolve({ ok: false, validation: failed })
      }
    })
  }

  start(input: SimulationLaunchInput): Promise<ControllerLaunchResult> {
    return this.launch(input)
  }

  cancelPreparation(): Promise<SimulationCommandResult> {
    return this.sendCommand('cancelPreparation', {})
  }

  pause(): Promise<SimulationCommandResult> {
    return this.sendCommand('pause', {})
  }

  resume(): Promise<SimulationCommandResult> {
    return this.sendCommand('resume', {})
  }

  reset(): Promise<SimulationCommandResult> {
    return this.sendCommand('reset', {})
  }

  setSpeed(speed: number): Promise<SimulationCommandResult> {
    return this.sendCommand('setSpeed', { speed })
  }

  selectAgent(agentId: string | null): Promise<SimulationCommandResult> {
    return this.sendCommand('selectAgent', { agentId })
  }

  requestSnapshot(): Promise<SimulationCommandResult> {
    return this.sendCommand('requestSnapshot', {})
  }

  /** Создаёт или изменяет зону только на паузе; воркер берёт текущее время. */
  upsertZone(zone: ZoneAnalyticsConfig): Promise<SimulationCommandResult> {
    return this.sendCommand('upsertZone', { zone })
  }

  createZone(zone: ZoneAnalyticsConfig): Promise<SimulationCommandResult> {
    return this.upsertZone(zone)
  }

  updateZone(zone: ZoneAnalyticsConfig): Promise<SimulationCommandResult> {
    return this.upsertZone(zone)
  }

  deleteZone(zoneId: string): Promise<SimulationCommandResult> {
    return this.sendCommand('deleteZone', { zoneId })
  }

  removeZone(zoneId: string): Promise<SimulationCommandResult> {
    return this.deleteZone(zoneId)
  }

  requestAnalytics(): Promise<SimulationCommandResult> {
    return this.sendCommand('requestAnalytics', {})
  }

  async requestResearchReport(): Promise<ResearchReport> {
    const result = await this.sendCommand('requestResearchReport', {})
    if (!result.ok || !result.researchReport) {
      throw new Error(result.message ?? 'Не удалось получить статистику переходов')
    }
    return result.researchReport
  }

  requestAnalyticsReport(
    meta?: SimulationAnalyticsReportMetaInput,
  ): Promise<SimulationAnalyticsReportResult> {
    const runId = this.state.runId
    if (this.disposed || !runId) {
      return Promise.resolve({
        ok: false,
        command: 'requestAnalyticsReport',
        status: this.disposed ? 'failed' : this.state.status,
        code: this.disposed ? 'DISPOSED' : 'NO_RUN',
        message: 'Нет активного запуска',
      })
    }
    const requestId = `cmd-${++this.requestCounter}`
    return new Promise<SimulationAnalyticsReportResult>((resolve) => {
      this.pendingAnalyticsReports.set(requestId, { runId, resolve })
      try {
        this.post({
          protocolVersion: SIMULATION_PROTOCOL_VERSION,
          kind: 'requestAnalyticsReport',
          runId,
          requestId,
          ...(meta !== undefined ? { meta } : {}),
        })
      } catch (error) {
        this.pendingAnalyticsReports.delete(requestId)
        resolve({
          ok: false,
          command: 'requestAnalyticsReport',
          status: this.state.status,
          code: 'WORKER_ERROR',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    })
  }

  getAnalyticsReport(
    meta?: SimulationAnalyticsReportMetaInput,
  ): Promise<SimulationAnalyticsReportResult> {
    return this.requestAnalyticsReport(meta)
  }

  /** Экспортирует .crowdrec на паузе или после завершения через transferable. */
  exportRecording(): Promise<SimulationRecordingExportResult> {
    const runId = this.state.runId
    if (this.disposed || !runId) {
      return Promise.resolve({
        ok: false,
        command: 'exportRecording',
        status: this.disposed ? 'failed' : this.state.status,
        code: this.disposed ? 'DISPOSED' : 'NO_RUN',
        message: 'Нет активного запуска',
      })
    }
    const requestId = `cmd-${++this.requestCounter}`
    return new Promise<SimulationRecordingExportResult>((resolve) => {
      this.pendingRecordingExports.set(requestId, { runId, resolve })
      try {
        this.post({
          protocolVersion: SIMULATION_PROTOCOL_VERSION,
          kind: 'exportRecording',
          runId,
          requestId,
        })
      } catch (error) {
        this.pendingRecordingExports.delete(requestId)
        resolve({
          ok: false,
          command: 'exportRecording',
          status: this.state.status,
          code: 'WORKER_ERROR',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    })
  }

  /** Явная команда UI для сохранения записи перед сбросом запуска. */
  saveRecordingBeforeReset(): Promise<SimulationRecordingExportResult> {
    return this.exportRecording()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.cancelPendingWork('DISPOSED', 'Контроллер остановлен')
    if (this.ownsWorker) {
      this.worker.terminate()
    }
    this.listeners.clear()
  }

  private sendCommand(
    command: SimulationCommandKind,
    payload:
      | { readonly speed: number }
      | { readonly agentId: string | null }
      | { readonly zone: ZoneAnalyticsConfig }
      | { readonly zoneId: string }
      | Record<string, never>,
  ): Promise<SimulationCommandResult> {
    const runId = this.state.runId
    if (this.disposed || !runId) {
      return Promise.resolve({
        ok: false,
        command,
        status: this.disposed ? 'failed' : this.state.status,
        code: this.disposed ? 'DISPOSED' : 'NO_RUN',
        message: 'Нет активного запуска',
      })
    }
    const requestId = `cmd-${++this.requestCounter}`
    const awaitAnalytics =
      command === 'pause' ||
      command === 'reset' ||
      command === 'upsertZone' ||
      command === 'deleteZone' ||
      command === 'requestAnalytics'
    return new Promise<SimulationCommandResult>((resolve) => {
      this.pendingCommands.set(requestId, {
        runId,
        command,
        awaitAnalytics,
        resolve,
      })
      try {
        const message = {
          protocolVersion: SIMULATION_PROTOCOL_VERSION,
          kind: command,
          runId,
          requestId,
          ...payload,
        } as ControllerToWorkerMessage
        this.post(message)
      } catch (error) {
        this.pendingCommands.delete(requestId)
        resolve({
          ok: false,
          command,
          status: this.state.status,
          code: 'WORKER_ERROR',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    })
  }

  private handleMessage(raw: unknown): void {
    if (this.disposed) return
    if (!isWorkerToControllerMessage(raw)) return
    switch (raw.kind) {
      case 'launchRejected':
        this.handleLaunchRejected(raw)
        return
      case 'preparationProgress':
        this.handlePreparationProgress(raw)
        return
      case 'prepared':
        this.handlePrepared(raw)
        return
      case 'snapshot':
        this.handleSnapshot(raw)
        return
      case 'zoneAnalytics':
        this.handleZoneAnalytics(raw)
        return
      case 'analyticsReport':
        this.handleAnalyticsReport(raw)
        return
      case 'recordingExport':
        this.handleRecordingExport(raw)
        return
      case 'flowFields':
        this.handleFlowFields(raw)
        return
      case 'flowField':
        this.handleFlowField(raw)
        return
      case 'commandResult':
        this.handleCommandResult(raw)
        return
      case 'error':
        this.handleWorkerMessageError(raw)
        return
    }
  }

  private handleLaunchRejected(message: LaunchRejectedMessage): void {
    const launch = this.pendingLaunch
    if (launch && launch.requestId === message.requestId) {
      this.pendingLaunch = null
      launch.resolve({ ok: false, validation: message.validation })
      if (this.state.runId === message.runId) {
        this.state = {
          ...this.state,
          status: 'idle',
          runId: null,
          validation: message.validation,
        }
      }
      this.emit({
        type: 'launchRejected',
        runId: message.runId,
        validation: message.validation,
      })
      return
    }
    if (this.state.runId === message.runId) {
      this.state = {
        ...this.state,
        status: 'idle',
        runId: null,
        validation: message.validation,
      }
    }
    this.emit({
      type: 'launchRejected',
      runId: message.runId,
      validation: message.validation,
    })
  }

  private handlePreparationProgress(message: PreparationProgressMessage): void {
    if (message.runId !== this.state.runId) return
    this.state = {
      ...this.state,
      status: message.status,
      progress: message.progress,
    }
    this.emit({ type: 'preparationProgress', message })
  }

  private handlePrepared(message: PreparedMessage): void {
    if (message.runId !== this.state.runId) return
    this.state = {
      ...this.state,
      status: message.status,
      progress: {
        phase: 'complete',
        completed: 1,
        total: 1,
        fraction: 1,
      },
      appliedSettings: message.appliedSettings,
      agents: message.agents,
      period: message.period,
      seed: message.seed,
      goalPointIds: message.goalPointIds,
      unreachableGoalIds: message.unreachableGoalIds,
      recordingIntervalSeconds: message.recordingIntervalSeconds ?? null,
    }
    this.emit({ type: 'prepared', message })
  }

  private handleSnapshot(message: SnapshotMessage): void {
    if (message.runId !== this.state.runId) return
    if (message.sequence <= this.lastSnapshotSequence) {
      this.ackSnapshot(message.runId, message.sequence)
      return
    }
    this.lastSnapshotSequence = message.sequence
    const currentAnalytics =
      this.state.analytics && this.state.analytics.runId === message.runId
        ? this.state.analytics
        : null
    const analytics =
      currentAnalytics === null
        ? this.state.analytics
        : message.modelTimeMs !== currentAnalytics.modelTimeMs ||
            (message.status === 'completed' &&
              currentAnalytics.status !== 'completed')
          ? {
              ...currentAnalytics,
              status: message.status,
              modelTimeMs: message.modelTimeMs,
              // Старые агрегаты с паузы/предыдущего шага нельзя показывать
              // как итоговые; достоверную сводку заменит zoneAnalytics.
              summaries: [],
            }
          : {
              ...currentAnalytics,
              status: message.status,
            }
    const analyticsReport =
      this.state.analyticsReport &&
      this.state.analyticsReport.runId === message.runId &&
      this.state.analyticsReport.status === message.status &&
      this.state.analyticsReport.modelTimeMs === message.modelTimeMs
        ? this.state.analyticsReport
        : null
    this.state = {
      ...this.state,
      status: message.status,
      speed: message.speed,
      lastSnapshot: message,
      analytics,
      analyticsReport,
    }
    this.ackSnapshot(message.runId, message.sequence)
    this.emit({ type: 'snapshot', message })
  }

  private handleZoneAnalytics(message: ZoneAnalyticsMessage): void {
    if (message.runId !== this.state.runId) return
    const analytics: SimulationAnalyticsView = {
      runId: message.runId,
      status: message.status,
      modelTimeMs: message.modelTimeMs,
      zones: message.zones,
      summaries: message.summaries,
    }
    this.state = {
      ...this.state,
      analytics,
      analyticsReport: null,
    }
    this.emit({ type: 'zoneAnalytics', message })
    if (message.requestId) {
      const pending = this.pendingCommands.get(message.requestId)
      if (pending) {
        pending.analyticsReady = true
        if (pending.awaitAnalytics && pending.deferredResult) {
          this.resolvePendingCommand(message.requestId, pending)
        }
      }
    }
  }

  private handleAnalyticsReport(message: AnalyticsReportMessage): void {
    if (message.runId !== this.state.runId) return
    const view: SimulationAnalyticsReportView = {
      runId: message.runId,
      status: message.status,
      modelTimeMs: message.modelTimeMs,
      report: message.report,
      json: message.json,
    }
    this.state = { ...this.state, analyticsReport: view }
    this.emit({ type: 'analyticsReport', message })
    if (message.requestId) {
      const pending = this.pendingAnalyticsReports.get(message.requestId)
      if (pending) {
        this.pendingAnalyticsReports.delete(message.requestId)
        const result: SimulationAnalyticsReportResult = {
          ok: true,
          status: message.status,
          modelTimeMs: message.modelTimeMs,
          report: message.report,
          json: message.json,
        }
        pending.resolve(result)
        this.emit({
          type: 'commandResult',
          result: {
            ok: true,
            command: 'requestAnalyticsReport',
            status: message.status,
          },
        })
      }
    }
  }

  private handleFlowFields(message: FlowFieldsMessage): void {
    if (message.runId !== this.state.runId) return
    if (message.snapshot.runId !== message.runId) return
    if (!this.flowFieldCache.storeSnapshot(message.snapshot)) return
    this.state = {
      ...this.state,
      flowFields: this.flowFieldCache.current,
    }
    this.emit({ type: 'flowFields', message })
  }

  private handleFlowField(message: FlowFieldMessage): void {
    if (message.runId !== this.state.runId) return
    const pending = message.requestId
      ? this.pendingFlowFieldRequests.get(message.requestId)
      : undefined
    let updated = false
    if (message.field.directionsStatus === 'included') {
      updated = this.flowFieldCache.updateFieldView(
        message.runId,
        message.field,
      )
    }
    if (updated) {
      this.state = {
        ...this.state,
        flowFields: this.flowFieldCache.current ?? this.state.flowFields,
      }
    }
    this.emit({ type: 'flowField', message })
    if (message.requestId && pending) {
      this.pendingFlowFieldRequests.delete(message.requestId)
      pending.resolve({
        ok: true,
        status: this.state.status,
        field: message.field,
      })
      this.emit({
        type: 'commandResult',
        result: {
          ok: true,
          command: 'requestFlowField',
          status: this.state.status,
        },
      })
    }
  }

  private handleRecordingExport(message: RecordingExportMessage): void {
    if (message.runId !== this.state.runId) return
    const pending = message.requestId
      ? this.pendingRecordingExports.get(message.requestId)
      : undefined
    if (message.requestId && pending) {
      this.pendingRecordingExports.delete(message.requestId)
      pending.resolve({
        ok: true,
        status: message.status,
        modelTimeMs: message.modelTimeMs,
        bytes: message.bytes,
        finalized: message.finalized,
        snapshotCount: message.snapshotCount,
        intervalSeconds: message.intervalSeconds,
      })
      this.emit({
        type: 'commandResult',
        result: {
          ok: true,
          command: 'exportRecording',
          status: message.status,
        },
      })
    }
    this.emit({ type: 'recordingExport', message })
  }

  private handleCommandResult(message: CommandResultMessage): void {
    if (message.kind === 'commandResult' && message.command === 'launch') {
      const launch = this.pendingLaunch
      if (
        launch &&
        (message.requestId === launch.requestId ||
          message.runId === launch.runId)
      ) {
        this.pendingLaunch = null
        if (message.ok) {
          if (message.runId && message.runId === this.state.runId) {
            this.state = { ...this.state, status: message.status }
          }
          launch.resolve({
            ok: true,
            runId: message.runId ?? launch.runId,
          })
        } else {
          const validation =
            this.state.validation ??
            failedValidation(
              message.code ?? 'LAUNCH_REJECTED',
              message.message ?? 'Запуск не прошёл проверку',
            )
          launch.resolve({ ok: false, validation })
        }
        this.emit({
          type: 'commandResult',
          result: this.toPublicResult(message),
        })
        return
      }
    }
    if (
      message.command === 'cancelPreparation' &&
      message.ok &&
      message.status === 'cancelled'
    ) {
      this.flowFieldCache.clear()
      if (this.state.flowFields !== null) {
        this.state = { ...this.state, flowFields: null }
      }
    }
    if (message.requestId) {
      const flowPending = this.pendingFlowFieldRequests.get(message.requestId)
      if (flowPending) {
        if (!message.ok) {
          this.pendingFlowFieldRequests.delete(message.requestId)
          flowPending.resolve({
            ok: false,
            command: 'requestFlowField',
            status: message.status,
            ...(message.code !== undefined ? { code: message.code } : {}),
            ...(message.message !== undefined
              ? { message: message.message }
              : {}),
          })
          this.emit({
            type: 'commandResult',
            result: this.toPublicResult(message),
          })
        }
        return
      }
      const recordingPending = this.pendingRecordingExports.get(
        message.requestId,
      )
      if (recordingPending) {
        if (!message.ok) {
          this.pendingRecordingExports.delete(message.requestId)
          recordingPending.resolve({
            ok: false,
            command: 'exportRecording',
            status: message.status,
            ...(message.code !== undefined ? { code: message.code } : {}),
            ...(message.message !== undefined
              ? { message: message.message }
              : {}),
          })
          this.emit({
            type: 'commandResult',
            result: this.toPublicResult(message),
          })
        }
        return
      }
      const reportPending = this.pendingAnalyticsReports.get(message.requestId)
      if (reportPending) {
        if (!message.ok) {
          this.pendingAnalyticsReports.delete(message.requestId)
          const result: SimulationAnalyticsReportResult = {
            ok: false,
            command: 'requestAnalyticsReport',
            status: message.status,
            ...(message.code !== undefined ? { code: message.code } : {}),
            ...(message.message !== undefined
              ? { message: message.message }
              : {}),
          }
          reportPending.resolve(result)
          this.emit({
            type: 'commandResult',
            result: this.toPublicResult(message),
          })
        }
        return
      }
      const pending = this.pendingCommands.get(message.requestId)
      if (pending) {
        const result = this.toPublicResult(message)
        if (pending.command === 'requestResearchReport') {
          if (message.runId !== pending.runId || message.command !== pending.command) return
          this.pendingCommands.delete(message.requestId)
          pending.resolve({ ...result, researchReport: message.researchReport })
          return
        }
        if (message.runId === this.state.runId && message.runId !== null) {
          this.state = this.withStatus(message.status)
        }
        if (
          pending.awaitAnalytics &&
          message.ok &&
          message.status === 'paused'
        ) {
          pending.deferredResult = result
          if (pending.analyticsReady) {
            this.resolvePendingCommand(message.requestId, pending)
          }
          return
        }
        this.pendingCommands.delete(message.requestId)
        pending.resolve(result)
        this.emit({ type: 'commandResult', result })
        return
      }
    }
    if (
      message.runId !== null &&
      message.runId === this.state.runId &&
      message.command !== 'launch'
    ) {
      this.state = this.withStatus(message.status)
    }
  }

  private resolvePendingCommand(
    requestId: string,
    pending: PendingCommand,
  ): void {
    const result = pending.deferredResult
    if (!result) return
    this.pendingCommands.delete(requestId)
    pending.resolve(result)
    this.emit({ type: 'commandResult', result })
  }

  private withStatus(status: SimulationRunStatus): SimulationControllerState {
    return {
      ...this.state,
      status,
      analytics: this.state.analytics
        ? { ...this.state.analytics, status }
        : this.state.analytics,
      analyticsReport:
        this.state.analyticsReport &&
        this.state.analyticsReport.status === status
          ? this.state.analyticsReport
          : null,
    }
  }

  private handleWorkerMessageError(message: WorkerErrorMessage): void {
    if (message.runId !== null && message.runId !== this.state.runId) return
    this.state = {
      ...this.withStatus(
        message.runId === this.state.runId
          ? message.status
          : this.state.status,
      ),
      error: { code: message.code, message: message.message },
    }
    const launch = this.pendingLaunch
    if (
      launch &&
      (message.requestId === launch.requestId ||
        message.runId === launch.runId)
    ) {
      this.pendingLaunch = null
      launch.resolve({
        ok: false,
        validation: failedValidation(message.code, message.message),
      })
    }
    if (message.requestId) {
      const flowPending = this.pendingFlowFieldRequests.get(message.requestId)
      if (flowPending) {
        this.pendingFlowFieldRequests.delete(message.requestId)
        flowPending.resolve({
          ok: false,
          command: 'requestFlowField',
          status: message.status,
          code: message.code,
          message: message.message,
        })
      }
      const exportPending = this.pendingRecordingExports.get(
        message.requestId,
      )
      if (exportPending) {
        this.pendingRecordingExports.delete(message.requestId)
        exportPending.resolve({
          ok: false,
          command: 'exportRecording',
          status: message.status,
          code: message.code,
          message: message.message,
        })
      }
      const reportPending = this.pendingAnalyticsReports.get(message.requestId)
      if (reportPending) {
        this.pendingAnalyticsReports.delete(message.requestId)
        reportPending.resolve({
          ok: false,
          command: 'requestAnalyticsReport',
          status: message.status,
          code: message.code,
          message: message.message,
        })
      }
      const pending = this.pendingCommands.get(message.requestId)
      if (pending) {
        this.pendingCommands.delete(message.requestId)
        pending.resolve({
          ok: false,
          command: pending.command,
          status: message.status,
          code: message.code,
          message: message.message,
        })
      }
    }
    this.emit({
      type: 'error',
      error: {
        runId: message.runId,
        code: message.code,
        message: message.message,
        status: message.status,
      },
    })
  }

  private handleWorkerError(message: string): void {
    this.cancelPendingWork('WORKER_ERROR', message)
    if (this.state.runId) {
      this.state = {
        ...this.state,
        status: 'failed',
        error: { code: 'WORKER_ERROR', message },
      }
    }
    this.emit({
      type: 'error',
      error: {
        runId: this.state.runId,
        code: 'WORKER_ERROR',
        message,
        status: 'failed',
      },
    })
  }

  private cancelPendingWork(code: string, message: string): void {
    if (this.pendingLaunch) {
      const launch = this.pendingLaunch
      this.pendingLaunch = null
      launch.resolve({
        ok: false,
        validation: failedValidation(code, message),
      })
    }
    for (const [requestId, pending] of this.pendingCommands) {
      this.pendingCommands.delete(requestId)
      pending.resolve({
        ok: false,
        command: pending.command,
        status: this.state.status,
        code,
        message,
      })
    }
    for (const [requestId, pending] of this.pendingAnalyticsReports) {
      this.pendingAnalyticsReports.delete(requestId)
      pending.resolve({
        ok: false,
        command: 'requestAnalyticsReport',
        status: this.state.status,
        code,
        message,
      })
    }
    for (const [requestId, pending] of this.pendingRecordingExports) {
      this.pendingRecordingExports.delete(requestId)
      pending.resolve({
        ok: false,
        command: 'exportRecording',
        status: this.state.status,
        code,
        message,
      })
    }
    for (const [requestId, pending] of this.pendingFlowFieldRequests) {
      this.pendingFlowFieldRequests.delete(requestId)
      pending.resolve({
        ok: false,
        command: 'requestFlowField',
        status: this.state.status,
        code,
        message,
      })
    }
  }

  private toPublicResult(
    message: CommandResultMessage,
  ): SimulationCommandResult {
    return {
      ok: message.ok,
      command: message.command,
      status: message.status,
      ...(message.code !== undefined ? { code: message.code } : {}),
      ...(message.message !== undefined ? { message: message.message } : {}),
    }
  }

  private ackSnapshot(runId: string, sequence: number): void {
    try {
      this.post({
        protocolVersion: SIMULATION_PROTOCOL_VERSION,
        kind: 'ackSnapshot',
        runId,
        sequence,
      })
    } catch {
      // Controller may be disposed concurrently; Worker already terminated.
    }
  }

  private post(message: ControllerToWorkerMessage): void {
    if (this.disposed) {
      throw new Error('Контроллер остановлен')
    }
    this.worker.postMessage(message)
  }

  private emit(event: SimulationControllerEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event)
      } catch {
        // Ошибка подписчика не должна останавливать обработку сообщений Worker.
      }
    }
  }
}

export { isSimulationSpeed }
export type { SelectedAgentDetails }
