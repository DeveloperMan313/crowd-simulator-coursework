import type { Vec2 } from '@/models/common'
import type { MapBounds, MapEntity } from '@/models/map'
import type { FlowFieldUnreachableReason } from '@/engine/navigation'

export const FLOW_FIELD_VIEW_VERSION = 1 as const
export const DEFAULT_FLOW_FIELD_VIEW_BUDGET_BYTES = 50 * 250_000

/**
 * Компактное представление рассчитанного поля направлений одной точки.
 * originX/originY — верхний левый угол сетки в мировых координатах;
 * directions хранится построчно (row-major) в кодировке движка:
 * 0 — нет направления, 1..8 — направление, 9 — цель.
 */
export interface FlowFieldView {
  readonly pointId: string
  readonly originX: number
  readonly originY: number
  readonly columns: number
  readonly rows: number
  readonly cellSizeM: number
  readonly directions: Uint8Array
}

export type FlowFieldDirectionsStatus =
  | 'included'
  | 'deferred'
  | 'unreachable'

export interface FlowFieldViewGrid {
  readonly bounds: MapBounds
  readonly cellSizeM: number
  readonly columns: number
  readonly rows: number
  readonly cellCount: number
  readonly radiusM: number
}

export interface FlowFieldViewFieldMetadata {
  readonly goalPointId: string
  readonly goalPosition: Vec2
  readonly status: 'ready' | 'unreachable'
  readonly unreachableReason: FlowFieldUnreachableReason | null
  readonly anchorCellIndex: number
  readonly approachPoint: Vec2 | null
  readonly approachDistanceM: number
  readonly reachableCellCount: number
  readonly directionsBytes: number
}

export interface FlowFieldViewField extends FlowFieldViewFieldMetadata {
  readonly directionsStatus: FlowFieldDirectionsStatus
  readonly directions: Uint8Array | null
}

export interface FlowFieldViewSnapshot {
  readonly version: typeof FLOW_FIELD_VIEW_VERSION
  readonly runId: string
  readonly mapId: string
  readonly mapFingerprint: string
  readonly grid: FlowFieldViewGrid
  readonly fields: readonly FlowFieldViewField[]
  readonly includedBytes: number
  readonly totalDirectionsBytes: number
  readonly budgetBytes: number
  readonly complete: boolean
}

export interface FlowFieldViewSourceField {
  readonly metadata: FlowFieldViewFieldMetadata
  copyDirections(): Uint8Array | null
}

export interface BuildFlowFieldViewSnapshotInput {
  readonly runId: string
  readonly map: MapEntity
  readonly grid: FlowFieldViewGrid
  readonly fields: readonly FlowFieldViewSourceField[]
  readonly budgetBytes?: number
  readonly mapFingerprint?: string
  readonly version?: typeof FLOW_FIELD_VIEW_VERSION
}

export interface FlowFieldViewSnapshotLookupOptions {
  readonly cellSizeM?: number
  readonly radiusM?: number
  readonly runId?: string
}
