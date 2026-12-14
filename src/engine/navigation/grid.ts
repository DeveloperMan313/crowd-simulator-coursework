import type { Vec2 } from '@/models/common'
import type { MapBounds, MapEntity } from '@/models/map'
import { GEOMETRY_EPSILON, isSupportedBounds } from '@/engine/geometry'
import {
  PreparedNavigationGeometry,
  type PointMeasurement,
} from './geometry-index'

export const DEFAULT_GRID_CELL_SIZE_M = 0.2
export const DEFAULT_WALL_PENALTY_DISTANCE_M = 1
export const DEFAULT_WALL_PENALTY_STRENGTH = 1

export const DIRECTION_COUNT = 8
export const DIRECTION_DX: readonly number[] = [1, 1, 0, -1, -1, -1, 0, 1]
export const DIRECTION_DY: readonly number[] = [0, 1, 1, 1, 0, -1, -1, -1]
export const DIAGONAL_STEP_FACTOR = Math.SQRT2

export const FLOW_DIRECTION_NONE = 0
export const FLOW_DIRECTION_GOAL = 9

export interface NavigationGrid {
  readonly bounds: MapBounds
  readonly cellSizeM: number
  readonly columns: number
  readonly rows: number
  readonly cellCount: number
  /** Единый радиус, для которого построена сетка и поле стоимости. */
  readonly radiusM: number
  /** 0 — непроходимая ячейка, >= 1 — множитель стоимости из-за близости стен. */
  readonly weights: Float32Array
  /** Бит d установлен, если переход в направлении d разрешён для диска radiusM. */
  readonly transitions: Uint8Array
  /** Ячейка рядом со стеной или препятствием: интерполяция требует точной проверки. */
  readonly nearWall: Uint8Array
}

export interface GridOptions {
  readonly cellSizeM?: number
  readonly wallPenaltyDistanceM?: number
  readonly wallPenaltyStrength?: number
}

export interface NormalizedGridOptions {
  readonly cellSizeM: number
  readonly wallPenaltyDistanceM: number
  readonly wallPenaltyStrength: number
}

export interface NavigationGridBuilder {
  readonly grid: NavigationGrid
  readonly geometry: PreparedNavigationGeometry
  buildCostRows(startRow: number, endRow: number): void
  buildTransitionRows(startRow: number, endRow: number): void
}

export function normalizeGridOptions(
  options: GridOptions = {},
): NormalizedGridOptions {
  const cellSizeM = options.cellSizeM ?? DEFAULT_GRID_CELL_SIZE_M
  const wallPenaltyDistanceM =
    options.wallPenaltyDistanceM ?? DEFAULT_WALL_PENALTY_DISTANCE_M
  const wallPenaltyStrength =
    options.wallPenaltyStrength ?? DEFAULT_WALL_PENALTY_STRENGTH
  if (!Number.isFinite(cellSizeM) || cellSizeM <= 0) {
    throw new RangeError('Размер ячейки сетки должен быть положительным конечным числом')
  }
  if (!Number.isFinite(wallPenaltyDistanceM) || wallPenaltyDistanceM < 0) {
    throw new RangeError(
      'Дистанция штрафа у стен должна быть неотрицательным конечным числом',
    )
  }
  if (!Number.isFinite(wallPenaltyStrength) || wallPenaltyStrength < 0) {
    throw new RangeError(
      'Сила штрафа у стен должна быть неотрицательным конечным числом',
    )
  }
  return { cellSizeM, wallPenaltyDistanceM, wallPenaltyStrength }
}

function gridSizeForSpan(span: number, cellSizeM: number): number {
  const ratio = span / cellSizeM
  const rounded = Math.round(ratio)
  if (
    Number.isFinite(ratio) &&
    Math.abs(ratio - rounded) <= 1e-9 * Math.max(1, Math.abs(ratio))
  ) {
    return Math.max(1, rounded)
  }
  return Math.max(1, Math.ceil(ratio))
}

export function cellCenterX(grid: NavigationGrid, column: number): number {
  return grid.bounds.x + (column + 0.5) * grid.cellSizeM
}

export function cellCenterY(grid: NavigationGrid, row: number): number {
  return grid.bounds.y + (row + 0.5) * grid.cellSizeM
}

export function cellIndex(
  grid: NavigationGrid,
  column: number,
  row: number,
): number {
  return row * grid.columns + column
}

export function cellCenter(grid: NavigationGrid, index: number): Vec2 {
  const row = Math.floor(index / grid.columns)
  const column = index - row * grid.columns
  return {
    x: cellCenterX(grid, column),
    y: cellCenterY(grid, row),
  }
}

export function containingCellIndex(
  grid: NavigationGrid,
  point: Vec2,
): number {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    point.x < grid.bounds.x ||
    point.x > grid.bounds.x + grid.bounds.width ||
    point.y < grid.bounds.y ||
    point.y > grid.bounds.y + grid.bounds.height
  ) {
    return -1
  }
  const rawColumn = Math.floor((point.x - grid.bounds.x) / grid.cellSizeM)
  const rawRow = Math.floor((point.y - grid.bounds.y) / grid.cellSizeM)
  const column = Math.min(Math.max(rawColumn, 0), grid.columns - 1)
  const row = Math.min(Math.max(rawRow, 0), grid.rows - 1)
  return row * grid.columns + column
}

export type AnchorCellFilter = (index: number) => boolean

const MAX_ANCHOR_RING = 4

/**
 * Ищет ближайшую к точке ячейку, центр которой допустим для диска radius
 * и соединён с точкой прямолинейным проходом диска.
 */
export function findAnchorCell(
  grid: NavigationGrid,
  geometry: PreparedNavigationGeometry,
  point: Vec2,
  radiusM: number,
  filter?: AnchorCellFilter,
): number {
  const base = containingCellIndex(grid, point)
  if (base < 0) return -1
  const baseRow = Math.floor(base / grid.columns)
  const baseColumn = base - baseRow * grid.columns

  for (let ring = 0; ring <= MAX_ANCHOR_RING; ring += 1) {
    const candidates: { index: number; column: number; row: number; distance: number }[] = []
    const minRow = Math.max(0, baseRow - ring)
    const maxRow = Math.min(grid.rows - 1, baseRow + ring)
    const minColumn = Math.max(0, baseColumn - ring)
    const maxColumn = Math.min(grid.columns - 1, baseColumn + ring)
    for (let row = minRow; row <= maxRow; row += 1) {
      for (let column = minColumn; column <= maxColumn; column += 1) {
        if (Math.max(Math.abs(row - baseRow), Math.abs(column - baseColumn)) !== ring) {
          continue
        }
        const index = row * grid.columns + column
        if (grid.weights[index]! <= 0) continue
        if (filter && !filter(index)) continue
        const centerX = cellCenterX(grid, column)
        const centerY = cellCenterY(grid, row)
        const dx = centerX - point.x
        const dy = centerY - point.y
        candidates.push({
          index,
          column,
          row,
          distance: dx * dx + dy * dy,
        })
      }
    }
    candidates.sort((left, right) => left.distance - right.distance)
    for (const candidate of candidates) {
      const center = {
        x: cellCenterX(grid, candidate.column),
        y: cellCenterY(grid, candidate.row),
      }
      if (geometry.isSegmentClear(point, center, radiusM)) {
        return candidate.index
      }
    }
  }
  return -1
}

export function createNavigationGrid(
  map: MapEntity,
  radiusM: number,
  options: GridOptions = {},
): NavigationGridBuilder {
  if (!isSupportedBounds(map.bounds)) {
    throw new RangeError('Границы карты должны быть конечными и положительными')
  }
  if (!Number.isFinite(radiusM) || radiusM <= 0) {
    throw new RangeError('Максимальный радиус активных участников должен быть положительным')
  }
  const maximumRadius = Math.min(map.bounds.width, map.bounds.height) / 2
  if (
    !Number.isFinite(maximumRadius) ||
    radiusM + GEOMETRY_EPSILON >= maximumRadius
  ) {
    throw new RangeError(
      'Радиус не помещается в границы карты: недоступен ни один допустимый центр диска',
    )
  }
  const config = normalizeGridOptions(options)
  const columns = gridSizeForSpan(map.bounds.width, config.cellSizeM)
  const rows = gridSizeForSpan(map.bounds.height, config.cellSizeM)
  const cellCount = columns * rows
  if (
    !Number.isSafeInteger(cellCount) ||
    cellCount <= 0 ||
    cellCount > 0x7fffffff
  ) {
    throw new RangeError('Сетка навигации слишком велика для расчёта')
  }

  const marginM =
    radiusM +
    Math.max(config.wallPenaltyDistanceM, config.cellSizeM * 3) +
    GEOMETRY_EPSILON
  const geometry = new PreparedNavigationGeometry(
    map,
    radiusM,
    marginM,
    config.cellSizeM,
  )
  const grid: NavigationGrid = {
    bounds: map.bounds,
    cellSizeM: config.cellSizeM,
    columns,
    rows,
    cellCount,
    radiusM,
    weights: new Float32Array(cellCount),
    transitions: new Uint8Array(cellCount),
    nearWall: new Uint8Array(cellCount),
  }
  const nearWallThreshold =
    radiusM + config.cellSizeM * Math.SQRT1_2 + GEOMETRY_EPSILON

  const measureCell = (column: number, row: number): PointMeasurement => {
    const center = {
      x: cellCenterX(grid, column),
      y: cellCenterY(grid, row),
    }
    return geometry.measurePoint(center, radiusM)
  }

  return {
    grid,
    geometry,
    buildCostRows(startRow: number, endRow: number): void {
      const begin = Math.max(0, startRow)
      const finish = Math.min(rows, endRow)
      for (let row = begin; row < finish; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const index = row * columns + column
          const measurement = measureCell(column, row)
          if (!measurement.allowed) {
            grid.weights[index] = 0
            grid.nearWall[index] = 1
            continue
          }
          const gap = Math.max(0, measurement.clearance - radiusM)
          let weight = 1
          if (
            config.wallPenaltyDistanceM > 0 &&
            gap < config.wallPenaltyDistanceM &&
            config.wallPenaltyStrength > 0
          ) {
            const t = 1 - gap / config.wallPenaltyDistanceM
            weight = 1 + config.wallPenaltyStrength * t * t
          }
          grid.weights[index] = weight
          grid.nearWall[index] =
            measurement.clearance <= nearWallThreshold ? 1 : 0
        }
      }
    },
    buildTransitionRows(startRow: number, endRow: number): void {
      const begin = Math.max(0, startRow)
      const finish = Math.min(rows, endRow)
      for (let row = begin; row < finish; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const index = row * columns + column
          if (grid.weights[index]! <= 0) continue
          for (let direction = 0; direction < 4; direction += 1) {
            const dx = DIRECTION_DX[direction]!
            const dy = DIRECTION_DY[direction]!
            const targetColumn = column + dx
            const targetRow = row + dy
            if (
              targetColumn < 0 ||
              targetColumn >= columns ||
              targetRow < 0 ||
              targetRow >= rows
            ) {
              continue
            }
            const targetIndex = targetRow * columns + targetColumn
            if (grid.weights[targetIndex]! <= 0) continue
            if (direction % 2 === 1) {
              const sideX = row * columns + targetColumn
              const sideY = targetRow * columns + column
              if (grid.weights[sideX]! <= 0 || grid.weights[sideY]! <= 0) {
                continue
              }
            }
            const from = {
              x: cellCenterX(grid, column),
              y: cellCenterY(grid, row),
            }
            const to = {
              x: cellCenterX(grid, targetColumn),
              y: cellCenterY(grid, targetRow),
            }
            if (!geometry.isSegmentClear(from, to, radiusM)) continue
            grid.transitions[index] =
              grid.transitions[index]! | (1 << direction)
            const opposite = (direction + 4) % DIRECTION_COUNT
            grid.transitions[targetIndex] =
              grid.transitions[targetIndex]! | (1 << opposite)
          }
        }
      }
    },
  }
}
