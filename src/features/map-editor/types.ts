import type { FormatIssue } from '@/models/documents'
import type { Vec2 } from '@/models/common'
import type { MapPoint } from '@/models/map'
import type { MapGeometryValidationResult, PositionBlockReason } from '@/engine/geometry'

/** Шаг сетки привязки по умолчанию, метры. */
export const DEFAULT_GRID_STEP_METERS = 1
/** Радиус попадания указателя по умолчанию, CSS-пиксели. */
export const DEFAULT_HIT_TOLERANCE_PIXELS = 8
/** Интервал, в пределах которого два нажатия считаются двойным кликом, мс. */
export const DOUBLE_CLICK_INTERVAL_MS = 300
/** Максимальное расстояние между нажатиями двойного клика, CSS-пиксели. */
export const DOUBLE_CLICK_DISTANCE_PIXELS = 6

export type MapEditorMode = 'select' | 'create-obstacle' | 'create-point'

/** Черновик препятствия: `closed` фиксируется в момент запуска инструмента. */
export interface ObstacleDraft {
  closed: boolean
  vertices: Vec2[]
}

export interface PointTool {
  name: string
}

export type MapEditorSelection =
  | { kind: 'point'; pointId: string }
  | { kind: 'obstacle'; obstacleId: string; vertexIndex: number | null }

export type MapEditorHit =
  | {
      kind: 'vertex'
      obstacleId: string
      vertexIndex: number
      position: Vec2
      distance: number
    }
  | { kind: 'point'; pointId: string; position: Vec2; distance: number }
  | { kind: 'obstacle'; obstacleId: string; distance: number }

export type MapEditorDragTarget =
  | { kind: 'point'; pointId: string }
  | { kind: 'obstacle'; obstacleId: string }
  | { kind: 'vertex'; obstacleId: string; vertexIndex: number }

export interface MapEditorDragState {
  target: MapEditorDragTarget
  pointerId: number | null
}

export interface MapEditorIssue {
  code: string
  message: string
}

export interface MapEditorDiagnostic {
  severity: 'error' | 'warning'
  code: string
  message: string
  field?: string
  obstacleId?: string
  pointId?: string
  source: 'schema' | 'geometry' | 'context'
}

export interface MapValidationReport {
  valid: boolean
  formatIssues: FormatIssue[]
  geometry: MapGeometryValidationResult
  diagnostics: MapEditorDiagnostic[]
}

export interface PointPlacementRejection {
  reason: PositionBlockReason | 'NO_MAP' | 'NO_ACTIVE_POINT_TOOL' | 'INVALID_NAME'
  message: string
  obstacleId?: string | null
}

export type PlacePointResult =
  | { ok: true; point: MapPoint }
  | ({ ok: false } & PointPlacementRejection)

export interface MapEditorKeyEvent {
  key: string
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  target?: EventTarget | null
  defaultPrevented?: boolean
  preventDefault?: () => void
}

export interface MapEditorOptions {
  snapToGrid?: boolean
  gridStepMeters?: number
  hitTolerancePixels?: number
  viewZoom?: number
  obstacleClosedSetting?: boolean
  generateId?: (prefix: string, existingIds: ReadonlySet<string>) => string
}

