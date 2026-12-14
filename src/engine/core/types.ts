import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type { Vec2 } from '@/models/common'
import type { Diagnostic } from '@/models/diagnostics'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import type { ExperimentPeriod, ScheduleEntity } from '@/models/schedule'
import type { ModelSettings } from '@/models/settings'
import type { RoomEvent } from '@/engine/rooms'
import type { ScheduleExitPlacement } from '@/engine/schedules'

export const SIMULATION_SPEEDS = [
  0.25,
  0.5,
  1,
  2,
  5,
  10,
  30,
  60,
] as const

export type SimulationSpeed = (typeof SIMULATION_SPEEDS)[number]

export function isSimulationSpeed(value: unknown): value is SimulationSpeed {
  return (
    typeof value === 'number' &&
    (SIMULATION_SPEEDS as readonly number[]).includes(value)
  )
}

export const DEFAULT_RECORDING_INTERVAL_SECONDS = 1

export type SimulationSettingsInput = Partial<ModelSettings>

export interface SimulationLaunchInput {
  readonly map: MapEntity
  readonly groups: readonly GroupEntity[]
  readonly schedule: ScheduleEntity
  /** Период запуска; по умолчанию период расписания. Не меняет расписание. */
  readonly period?: ExperimentPeriod
  /** Параметры модели до запуска; pathTimeMargin явно переопределяет расписание. */
  readonly settings?: SimulationSettingsInput
  /** Выключенный рендер не останавливает расчёт и не меняет модельные шаги. */
  readonly renderEnabled?: boolean
  /** Начальные зоны аналитики; наблюдение начинается с периода запуска. */
  readonly zones?: readonly ZoneAnalyticsConfig[]
  /** Интервал снимков записи .crowdrec в секундах модельного времени. */
  readonly recordingIntervalSeconds?: number
}

export interface SimulationAnalyticsReportMetaInput {
  readonly id?: string
  readonly name?: string
}

export interface AppliedSimulationSettings {
  readonly seed: number
  readonly stepFrequencyHz: number
  readonly stepSeconds: number
  readonly cellSizeM: number
  readonly neighborRadiusM: number
  readonly neighborAngleDeg: number
  readonly followWeight: number
  readonly separationWeight: number
  readonly overlapToleranceM: number
  readonly collisionIterations: number
  /** Действующий запас пути: явная правка запуска либо значение расписания. */
  readonly pathTimeMargin: number
  /** Глобальные значения не переопределяют настройки конкретных точек карты. */
  readonly roomCapacity: number
  readonly roomThroughput: number
}

export interface SimulationLaunchSnapshot {
  readonly map: MapEntity
  readonly groups: readonly GroupEntity[]
  readonly schedule: ScheduleEntity
  readonly period: ExperimentPeriod
  readonly appliedSettings: AppliedSimulationSettings
  readonly renderEnabled: boolean
  /** Присутствует, если при запуске заданы начальные зоны аналитики. */
  readonly zones?: readonly ZoneAnalyticsConfig[]
  /** Присутствует, если интервал записи явно задан при запуске. */
  readonly recordingIntervalSeconds?: number
}

export interface SimulationLaunchIssue {
  readonly code: string
  readonly message: string
  readonly field?: string
}

export interface SimulationLaunchValidation {
  readonly ready: boolean
  readonly diagnostics: readonly Diagnostic[]
  readonly issues: readonly SimulationLaunchIssue[]
  readonly missingGroupIds: readonly string[]
}

export type SimulationLaunchResult =
  | { readonly ok: true; readonly snapshot: SimulationLaunchSnapshot }
  | { readonly ok: false; readonly validation: SimulationLaunchValidation }

export type SimulationPreparationPhase =
  | 'grid'
  | 'fields'
  | 'runtime'
  | 'complete'

export interface SimulationPreparationProgress {
  readonly phase: SimulationPreparationPhase
  readonly completed: number
  readonly total: number
  readonly fraction: number
  readonly goalPointId?: string
}

export interface PointLoadState {
  readonly pointId: string
  readonly name: string
  readonly position: Vec2
  readonly capacity: number
  readonly throughput: number
  readonly occupancy: number
  readonly freeCapacity: number
  readonly entryQueueLength: number
  readonly exitQueueLength: number
}

export interface SimulationRouteSnapshot {
  readonly goalPointId: string
  readonly status: 'ok' | 'unreachable'
  readonly points: readonly Vec2[]
  readonly lengthM: number
  readonly direct: boolean
  readonly reason: string | null
}

export interface SelectedAgentDetails {
  readonly agentId: string
  readonly agentIndex: number
  readonly groupId: string
  readonly fullName: string
  readonly radiusM: number
  readonly maxSpeedMps: number
  readonly accelerationMps2: number
  readonly phase: 'on-map' | 'inside'
  readonly status: 'waiting' | 'moving' | 'inside' | 'unreachable'
  readonly position: Vec2
  readonly velocity: Vec2
  readonly speedMps: number
  readonly goalPointId: string | null
  readonly targetRecordId: string | null
  readonly targetOccurrenceIndex: number | null
  readonly insidePointId: string | null
  readonly exitRequested: boolean
  readonly anchorPointId: string
  readonly route: SimulationRouteSnapshot | null
}

export interface SimulationAgentDescriptor {
  readonly agentIndex: number
  readonly agentId: string
  readonly groupId: string
  readonly fullName: string
  readonly radiusM: number
  readonly maxSpeedMps: number
  readonly accelerationMps2: number
  readonly startPointId: string
}

export interface SimulationStateArrays {
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
  readonly active: Uint8Array
}

export interface SimulationStateSnapshot {
  readonly step: number
  readonly modelTimeMs: number
  readonly elapsedSeconds: number
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly count: number
  readonly state: SimulationStateArrays
  readonly goalPointIds: readonly (string | null)[]
  readonly points: readonly PointLoadState[]
  readonly unreachableCount: number
  readonly unreachableAgentIds: readonly number[]
  readonly unreachableGoalCount: number
  readonly unreachableGoalIds: readonly string[]
  readonly selectedAgent: SelectedAgentDetails | null
}

export type SimulationRunStatus =
  | 'idle'
  | 'preparing'
  | 'paused'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed'

export type SimulationSnapshotStatus = 'running' | 'paused' | 'completed'

/**
 * Наблюдение завершённого модельного шага для будущих аналитики и записи.
 * Массивы состояния принадлежат движку и должны рассматриваться только для чтения.
 */
export interface SimulationStepObservation {
  readonly completedSteps: number
  readonly stepIndex: number
  readonly dtSeconds: number
  readonly timeStartMs: number
  readonly timeEndMs: number
  readonly modelTimeMs: number
  readonly seed: number
  readonly state: {
    readonly x: Float64Array
    readonly y: Float64Array
    readonly vx: Float64Array
    readonly vy: Float64Array
  }
  readonly activeMask: Uint8Array
  readonly goalPointIds: readonly (string | null)[]
  readonly roomEvents: readonly RoomEvent[]
  readonly exitPlacements: readonly ScheduleExitPlacement[]
}

/** Место подключения аналитики и записи без реализации в ядре. */
export interface SimulationStepHooks {
  onStep?(observation: SimulationStepObservation): void
}
