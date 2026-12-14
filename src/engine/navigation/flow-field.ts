import type { Vec2 } from '@/models/common'
import type { PreparedNavigationGeometry } from './geometry-index'
import {
  DIAGONAL_STEP_FACTOR,
  DIRECTION_COUNT,
  DIRECTION_DX,
  DIRECTION_DY,
  FLOW_DIRECTION_GOAL,
  cellCenter,
  cellCenterX,
  cellCenterY,
  cellIndex,
  containingCellIndex,
  findAnchorCell,
  type NavigationGrid,
} from './grid'
import { isSupportedPoint } from '@/engine/geometry'

export type FlowFieldStatus = 'ready' | 'unreachable'

export type FlowFieldUnreachableReason =
  | 'invalid_goal_position'
  | 'goal_blocked'
  | 'no_anchor_cell'
  | 'no_approach_point'

export interface FlowField {
  readonly goalPointId: string
  readonly goalPosition: Vec2
  readonly status: FlowFieldStatus
  readonly unreachableReason: FlowFieldUnreachableReason | null
  readonly anchorCellIndex: number
  /** Безопасная позиция подхода к двери для общего радиуса навигации. */
  readonly approachPoint: Vec2 | null
  /** Расстояние от approachPoint до двери. */
  readonly approachDistanceM: number
  /** Байт на ячейку; null для недостижимой цели. 0 — нет пути, 1..8 — направление, 9 — цель. */
  readonly directions: Uint8Array | null
  readonly reachableCellCount: number
}

export interface FlowFieldWorkspace {
  readonly cellCount: number
  readonly distances: Float64Array
  readonly heap: Int32Array
  readonly heapPositions: Int32Array
  heapSize: number
}

export function createFlowFieldWorkspace(cellCount: number): FlowFieldWorkspace {
  return {
    cellCount,
    distances: new Float64Array(cellCount),
    heap: new Int32Array(cellCount),
    heapPositions: new Int32Array(cellCount),
    heapSize: 0,
  }
}

function resetWorkspace(workspace: FlowFieldWorkspace): void {
  workspace.distances.fill(Number.POSITIVE_INFINITY)
  workspace.heapPositions.fill(-1)
  workspace.heapSize = 0
}

function siftUp(
  workspace: FlowFieldWorkspace,
  startPosition: number,
): void {
  const { heap, heapPositions, distances } = workspace
  let position = startPosition
  while (position > 0) {
    const parent = (position - 1) >> 1
    const currentCell = heap[position]!
    const parentCell = heap[parent]!
    if (distances[parentCell]! <= distances[currentCell]!) break
    heap[position] = parentCell
    heap[parent] = currentCell
    heapPositions[currentCell] = parent
    heapPositions[parentCell] = position
    position = parent
  }
}

function setDistance(
  workspace: FlowFieldWorkspace,
  cell: number,
  distance: number,
): void {
  workspace.distances[cell] = distance
  let position = workspace.heapPositions[cell]!
  if (position === -1) {
    position = workspace.heapSize
    workspace.heapSize += 1
    workspace.heap[position] = cell
    workspace.heapPositions[cell] = position
  }
  siftUp(workspace, position)
}

function popMin(workspace: FlowFieldWorkspace): number {
  const { heap, heapPositions, distances } = workspace
  const root = heap[0]!
  workspace.heapSize -= 1
  heapPositions[root] = -1
  if (workspace.heapSize === 0) return root
  const last = heap[workspace.heapSize]!
  heap[0] = last
  heapPositions[last] = 0
  let position = 0
  for (;;) {
    const left = position * 2 + 1
    if (left >= workspace.heapSize) break
    const right = left + 1
    let smallest = left
    if (
      right < workspace.heapSize &&
      distances[heap[right]!]! < distances[heap[left]!]!
    ) {
      smallest = right
    }
    if (distances[heap[position]!]! <= distances[heap[smallest]!]!) break
    const first = heap[position]!
    const second = heap[smallest]!
    heap[position] = second
    heap[smallest] = first
    heapPositions[second] = position
    heapPositions[first] = smallest
    position = smallest
  }
  return root
}

function unreachableField(
  goalPointId: string,
  goalPosition: Vec2,
  reason: FlowFieldUnreachableReason,
  approachPoint: Vec2 | null = null,
  approachDistanceM = Number.POSITIVE_INFINITY,
): FlowField {
  return {
    goalPointId,
    goalPosition: { ...goalPosition },
    status: 'unreachable',
    unreachableReason: reason,
    anchorCellIndex: -1,
    approachPoint: approachPoint ? { ...approachPoint } : null,
    approachDistanceM,
    directions: null,
    reachableCellCount: 0,
  }
}

interface ApproachCandidate {
  readonly anchorCell: number
  readonly approachPoint: Vec2
  readonly distanceM: number
}

function collectNearestAllowedCells(
  grid: NavigationGrid,
  point: Vec2,
  radiusM: number,
  limit: number,
): number[] {
  const containing = containingCellIndex(grid, point)
  if (containing < 0) return []
  const baseRow = Math.floor(containing / grid.columns)
  const baseColumn = containing - baseRow * grid.columns
  const ringLimit = Math.min(
    32,
    Math.max(
      4,
      Math.ceil((radiusM + grid.cellSizeM * 2) / grid.cellSizeM) + 2,
    ),
  )
  const nearby: { index: number; distance: number }[] = []
  const minRow = Math.max(0, baseRow - ringLimit)
  const maxRow = Math.min(grid.rows - 1, baseRow + ringLimit)
  const minColumn = Math.max(0, baseColumn - ringLimit)
  const maxColumn = Math.min(grid.columns - 1, baseColumn + ringLimit)
  for (let row = minRow; row <= maxRow; row += 1) {
    const centerY = cellCenterY(grid, row)
    for (let column = minColumn; column <= maxColumn; column += 1) {
      const index = cellIndex(grid, column, row)
      if (grid.weights[index]! <= 0) continue
      const centerX = cellCenterX(grid, column)
      const dx = centerX - point.x
      const dy = centerY - point.y
      nearby.push({ index, distance: dx * dx + dy * dy })
    }
  }
  if (nearby.length > 0) {
    nearby.sort((left, right) => left.distance - right.distance)
    return nearby.slice(0, limit).map((item) => item.index)
  }

  // Для очень больших радиусов допустимые центры могут быть далеко от двери.
  const best: { index: number; distance: number }[] = []
  for (let index = 0; index < grid.cellCount; index += 1) {
    if (grid.weights[index]! <= 0) continue
    const row = Math.floor(index / grid.columns)
    const column = index - row * grid.columns
    const centerX = cellCenterX(grid, column)
    const centerY = cellCenterY(grid, row)
    const dx = centerX - point.x
    const dy = centerY - point.y
    const distance = dx * dx + dy * dy
    if (best.length < limit) {
      best.push({ index, distance })
      best.sort((left, right) => left.distance - right.distance)
    } else if (distance < best[limit - 1]!.distance) {
      best[limit - 1] = { index, distance }
      let position = limit - 1
      while (
        position > 0 &&
        best[position]!.distance < best[position - 1]!.distance
      ) {
        const previous = best[position - 1]!
        best[position - 1] = best[position]!
        best[position] = previous
        position -= 1
      }
    }
  }
  return best.map((item) => item.index)
}

function findGoalApproach(
  grid: NavigationGrid,
  geometry: PreparedNavigationGeometry,
  door: Vec2,
  radiusM: number,
): ApproachCandidate | null {
  const candidates = collectNearestAllowedCells(grid, door, radiusM, 24)
  let best: ApproachCandidate | null = null
  let bestAnchorDistance = Number.POSITIVE_INFINITY
  for (const anchorCell of candidates) {
    const anchor = cellCenter(grid, anchorCell)
    if (!geometry.isSegmentClear(door, anchor, 0)) continue
    let approachPoint: Vec2
    if (geometry.pointAllowed(door, radiusM)) {
      if (!geometry.isSegmentClear(anchor, door, radiusM)) continue
      approachPoint = { x: door.x, y: door.y }
    } else {
      let low = 0
      let high = 1
      let lastSafeX = anchor.x
      let lastSafeY = anchor.y
      for (let iteration = 0; iteration < 24; iteration += 1) {
        const middle = (low + high) / 2
        const candidateX = anchor.x + (door.x - anchor.x) * middle
        const candidateY = anchor.y + (door.y - anchor.y) * middle
        const candidate = { x: candidateX, y: candidateY }
        if (
          geometry.pointAllowed(candidate, radiusM) &&
          geometry.isSegmentClear(anchor, candidate, radiusM)
        ) {
          low = middle
          lastSafeX = candidateX
          lastSafeY = candidateY
        } else {
          high = middle
        }
      }
      approachPoint = { x: lastSafeX, y: lastSafeY }
      if (
        !geometry.pointAllowed(approachPoint, radiusM) ||
        !geometry.isSegmentClear(anchor, approachPoint, radiusM)
      ) {
        continue
      }
    }
    const distanceM = Math.hypot(
      door.x - approachPoint.x,
      door.y - approachPoint.y,
    )
    if (!Number.isFinite(distanceM) || distanceM > radiusM + 1e-9) continue
    const anchorDistance = Math.hypot(
      anchor.x - approachPoint.x,
      anchor.y - approachPoint.y,
    )
    // Семя поля должно быть рядом с подходом, иначе направления соседних
    // ячеек и финальный вектор к approachPoint могут противоречить друг другу.
    if (
      !best ||
      anchorDistance < bestAnchorDistance - 1e-12 ||
      (Math.abs(anchorDistance - bestAnchorDistance) <= 1e-12 &&
        distanceM < best.distanceM)
    ) {
      best = {
        anchorCell,
        approachPoint,
        distanceM,
      }
      bestAnchorDistance = anchorDistance
    }
  }
  return best
}

export function buildFlowField(
  grid: NavigationGrid,
  geometry: PreparedNavigationGeometry,
  workspace: FlowFieldWorkspace,
  goalPointId: string,
  goalPosition: Vec2,
  options: { readonly anchorCell?: number } = {},
): FlowField {
  if (!isSupportedPoint(goalPosition)) {
    return unreachableField(goalPointId, goalPosition, 'invalid_goal_position')
  }

  let approachPoint: Vec2 | null
  let approachDistanceM: number
  let anchorCell: number

  if (geometry.pointAllowed(goalPosition, grid.radiusM)) {
    approachPoint = { x: goalPosition.x, y: goalPosition.y }
    approachDistanceM = 0
    anchorCell =
      options.anchorCell !== undefined
        ? options.anchorCell
        : findAnchorCell(grid, geometry, goalPosition, grid.radiusM)
    if (anchorCell < 0) {
      return unreachableField(
        goalPointId,
        goalPosition,
        'no_anchor_cell',
        approachPoint,
        0,
      )
    }
  } else {
    const approach = findGoalApproach(
      grid,
      geometry,
      goalPosition,
      grid.radiusM,
    )
    if (!approach) {
      return unreachableField(
        goalPointId,
        goalPosition,
        'no_approach_point',
      )
    }
    approachPoint = approach.approachPoint
    approachDistanceM = approach.distanceM
    anchorCell = approach.anchorCell
  }

  resetWorkspace(workspace)
  const directions = new Uint8Array(grid.cellCount)
  directions[anchorCell] = FLOW_DIRECTION_GOAL
  workspace.distances[anchorCell] = 0
  workspace.heap[0] = anchorCell
  workspace.heapPositions[anchorCell] = 0
  workspace.heapSize = 1

  let reachableCellCount = 0
  const { columns, rows, weights, transitions, cellSizeM } = grid
  const diagonalCost = cellSizeM * DIAGONAL_STEP_FACTOR
  while (workspace.heapSize > 0) {
    const current = popMin(workspace)
    reachableCellCount += 1
    const currentDistance = workspace.distances[current]!
    const column = current % columns
    const row = (current - column) / columns
    const mask = transitions[current]!
    if (mask === 0) continue
    const currentWeight = weights[current]!
    for (let direction = 0; direction < DIRECTION_COUNT; direction += 1) {
      if ((mask & (1 << direction)) === 0) continue
      const targetColumn = column + DIRECTION_DX[direction]!
      const targetRow = row + DIRECTION_DY[direction]!
      if (
        targetColumn < 0 ||
        targetColumn >= columns ||
        targetRow < 0 ||
        targetRow >= rows
      ) {
        continue
      }
      const neighbor = targetRow * columns + targetColumn
      const stepLength = direction % 2 === 0 ? cellSizeM : diagonalCost
      const edgeCost =
        stepLength * ((currentWeight + weights[neighbor]!) * 0.5)
      const candidateDistance = currentDistance + edgeCost
      if (candidateDistance < workspace.distances[neighbor]!) {
        workspace.distances[neighbor] = candidateDistance
        const reverseDirection = (direction + 4) % DIRECTION_COUNT
        directions[neighbor] = reverseDirection + 1
        setDistance(workspace, neighbor, candidateDistance)
      }
    }
  }

  return {
    goalPointId,
    goalPosition: { ...goalPosition },
    status: 'ready',
    unreachableReason: null,
    anchorCellIndex: anchorCell,
    approachPoint: approachPoint ? { ...approachPoint } : null,
    approachDistanceM,
    directions,
    reachableCellCount,
  }
}
