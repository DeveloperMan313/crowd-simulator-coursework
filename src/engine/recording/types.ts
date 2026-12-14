import type {
  PointLoadState,
  SimulationAgentDescriptor,
  SimulationLaunchSnapshot,
  SimulationStateSnapshot,
} from '@/engine/core'
import type { Vec2 } from '@/models/common'

export const CROWDREC_MAGIC = 'CROWDREC'
export const CROWDREC_FORMAT_VERSION = 2 as const
export const CROWDREC_HEADER_SIZE = 72
export const CROWDREC_DIRECTORY_ENTRY_SIZE = 36
export const CROWDREC_LEGACY_FORMAT_VERSION = 1 as const
export const CROWDREC_LEGACY_HEADER_SIZE = 64

export type CrowdrecFormatVersion =
  | typeof CROWDREC_LEGACY_FORMAT_VERSION
  | typeof CROWDREC_FORMAT_VERSION

export const SNAPSHOT_KINDS = [
  'initial',
  'interval',
  'manual',
  'final',
] as const

export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number]

export type CrowdrecErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_MAGIC'
  | 'UNSUPPORTED_VERSION'
  | 'UNSUPPORTED_FLAGS'
  | 'INVALID_HEADER'
  | 'TRUNCATED'
  | 'INVALID_SIZES'
  | 'INVALID_METADATA'
  | 'INVALID_DIRECTORY'
  | 'CORRUPTED_DATA'
  | 'INVALID_SNAPSHOT'
  | 'LIMIT_EXCEEDED'

export class CrowdrecFormatError extends Error {
  readonly code: CrowdrecErrorCode

  constructor(code: CrowdrecErrorCode, message: string) {
    super(message)
    this.name = 'CrowdrecFormatError'
    this.code = code
  }
}

/**
 * Плоский снимок, совместимый с SnapshotMessage воркера, и SimulationStateSnapshot
 * (у последнего состояние лежит в поле state).
 */
export interface FlatRecordingSnapshot {
  readonly step: number
  readonly modelTimeMs: number
  readonly count: number
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly vx: ArrayLike<number>
  readonly vy: ArrayLike<number>
  readonly active: ArrayLike<number>
  readonly goalPointIds: readonly (string | null)[]
  readonly points: readonly PointLoadState[]
  /** Необязательная подсказка о помещении агента (для ручных снимков). */
  readonly insidePointIds?: readonly (string | null)[]
}

export type RecordingSnapshotSource =
  | SimulationStateSnapshot
  | FlatRecordingSnapshot

export interface RecordingMetadata {
  readonly launch: SimulationLaunchSnapshot
  readonly agents: readonly SimulationAgentDescriptor[]
  readonly goalPointIds: readonly string[]
  readonly intervalSeconds: number
  readonly seed: number
  readonly periodStartMs: number
  readonly periodEndMs: number
}

export interface RecordingSnapshot {
  readonly index: number
  readonly kind: SnapshotKind
  readonly step: number
  readonly modelTimeMs: number
  readonly elapsedSeconds: number
  readonly count: number
  readonly state: {
    readonly x: Float64Array
    readonly y: Float64Array
    readonly vx: Float64Array
    readonly vy: Float64Array
    readonly active: Uint8Array
  }
  readonly goalPointIds: readonly (string | null)[]
  /** Точка помещения, в котором находится агент, либо null на карте. */
  readonly insidePointIds: readonly (string | null)[]
  readonly points: readonly PointLoadState[]
}

export interface RecordingStatistics {
  readonly blocksDecoded: number
  readonly snapshotsDecoded: number
  readonly cachedBlocks: number
}

export interface RecordingPlayerState {
  readonly playing: boolean
  readonly speed: number
  readonly modelTimeMs: number
  readonly snapshotIndex: number
  readonly snapshotTimeMs: number
  readonly snapshot: RecordingSnapshot
  readonly firstModelTimeMs: number
  readonly lastModelTimeMs: number
  readonly selectedAgentId: string | null
  readonly selectedAgent: RecordingSelectedAgent | null
}

export interface RecordingSelectedAgent {
  readonly agentIndex: number
  readonly agentId: string
  readonly groupId: string
  readonly fullName: string
  readonly radiusM: number
  readonly maxSpeedMps: number
  readonly accelerationMps2: number
  readonly startPointId: string
  readonly position: Vec2
  readonly velocity: Vec2
  readonly speedMps: number
  readonly active: boolean
  readonly phase: 'on-map' | 'inside'
  readonly goalPointId: string | null
  readonly insidePointId: string | null
}

export interface SimulationRecorderOptions {
  /** Интервал снимков в секундах модельного времени. */
  readonly intervalSeconds: number
  /** Максимум снимков в одном gzip-блоке. */
  readonly maxSnapshotsPerBlock?: number
  /** Желаемый предел несжатого блока в байтах. */
  readonly maxBlockRawBytes?: number
}

export interface RecordingStepHookOptions {
  /**
   * Полный снимок движка (SimulationRun.captureStateSnapshot) для шага,
   * попавшего на интервал записи. Обязателен во время выполнения: только он
   * содержит достоверные длины очередей помещений.
   */
  readonly captureState?: () => RecordingSnapshotSource
}
