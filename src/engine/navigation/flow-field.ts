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
import { GEOMETRY_EPSILON, isSupportedPoint } from '@/engine/geometry'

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
  readonly approachPoint: Vec2
  readonly distanceM: number
}

const APPROACH_ANGLE_SAMPLES = 64
const APPROACH_RAY_SAMPLES = 16
const APPROACH_BINARY_STEPS = 16

function safeAlongRay(
  geometry: PreparedNavigationGeometry,
  door: Vec2,
  directionX: number,
  directionY: number,
  distance: number,
  radiusM: number,
): boolean {
  const point = {
    x: door.x + directionX * distance,
    y: door.y + directionY * distance,
  }
  if (!geometry.pointAllowed(point, radiusM)) return false
  return geometry.isSegmentClear(door, point, 0)
}

function safeDistanceForAngle(
  geometry: PreparedNavigationGeometry,
  door: Vec2,
  angle: number,
  radiusM: number,
  minimumDistance: number,
): number | null {
  if (minimumDistance > radiusM + 1e-9) return null
  const directionX = Math.cos(angle)
  const directionY = Math.sin(angle)
  if (
    safeAlongRay(
      geometry,
      door,
      directionX,
      directionY,
      minimumDistance,
      radiusM,
    )
  ) {
    return minimumDistance
  }
  const upper = radiusM
  if (upper - minimumDistance <= 1e-12) return null
  let previousDistance = minimumDistance
  let safeDistance = Number.POSITIVE_INFINITY
  for (let sample = 1; sample <= APPROACH_RAY_SAMPLES; sample += 1) {
    const distance =
      minimumDistance +
      ((upper - minimumDistance) * sample) / APPROACH_RAY_SAMPLES
    if (
      safeAlongRay(
        geometry,
        door,
        directionX,
        directionY,
        distance,
        radiusM,
      )
    ) {
      safeDistance = distance
      break
    }
    previousDistance = distance
  }
  if (!Number.isFinite(safeDistance)) return null
  let low = previousDistance
  let high = safeDistance
  for (let iteration = 0; iteration < APPROACH_BINARY_STEPS; iteration += 1) {
    const middle = (low + high) / 2
    if (
      safeAlongRay(
        geometry,
        door,
        directionX,
        directionY,
        middle,
        radiusM,
      )
    ) {
      high = middle
    } else {
      low = middle
    }
  }
  // Убедимся, что возвращаемая точка действительно допустима после округлений.
  if (
    !safeAlongRay(
      geometry,
      door,
      directionX,
      directionY,
      high,
      radiusM,
    )
  ) {
    return null
  }
  return high
}

function closestBoundaryApproach(
  grid: NavigationGrid,
  geometry: PreparedNavigationGeometry,
  door: Vec2,
  radiusM: number,
): Vec2 | null {
  const bounds = grid.bounds
  const margin = radiusM + GEOMETRY_EPSILON * 2
  if (
    margin * 2 >= bounds.width ||
    margin * 2 >= bounds.height
  ) {
    return null
  }
  const clampAxis = (
    value: number,
    start: number,
    span: number,
  ): number => {
    const fromStart = value - start
    if (fromStart <= margin) return start + margin
    if (span - fromStart <= margin) return start + (span - margin)
    return value
  }
  let x = clampAxis(door.x, bounds.x, bounds.width)
  let y = clampAxis(door.y, bounds.y, bounds.height)
  for (let iteration = 0; iteration < 8; iteration += 1) {
    const fromLeft = x - bounds.x
    const fromBottom = y - bounds.y
    const fromRight = bounds.width - fromLeft
    const fromTop = bounds.height - fromBottom
    const stepX = Math.max(
      GEOMETRY_EPSILON * 16,
      Math.abs(x) * Number.EPSILON * 2,
    )
    const stepY = Math.max(
      GEOMETRY_EPSILON * 16,
      Math.abs(y) * Number.EPSILON * 2,
    )
    let changed = false
    if (fromLeft <= radiusM + GEOMETRY_EPSILON) {
      x += stepX
      changed = true
    } else if (fromRight <= radiusM + GEOMETRY_EPSILON) {
      x -= stepX
      changed = true
    }
    if (fromBottom <= radiusM + GEOMETRY_EPSILON) {
      y += stepY
      changed = true
    } else if (fromTop <= radiusM + GEOMETRY_EPSILON) {
      y -= stepY
      changed = true
    }
    if (!changed) break
  }
  const candidate = { x, y }
  if (!geometry.pointAllowed(candidate, radiusM)) return null
  if (!geometry.isSegmentClear(door, candidate, 0)) return null
  return candidate
}

function findClosestSafeApproach(
  grid: NavigationGrid,
  geometry: PreparedNavigationGeometry,
  door: Vec2,
  radiusM: number,
): ApproachCandidate | null {
  if (!isSupportedPoint(door)) return null
  const measurement = geometry.measurePoint(door, 0)
  if (!measurement.allowed) return null
  const clearanceAtDoor = measurement.clearance
  if (clearanceAtDoor > radiusM + 1e-9) {
    return {
      approachPoint: { x: door.x, y: door.y },
      distanceM: 0,
    }
  }
  const boundaryApproach = closestBoundaryApproach(
    grid,
    geometry,
    door,
    radiusM,
  )
  if (boundaryApproach) {
    return {
      approachPoint: boundaryApproach,
      distanceM: Math.hypot(
        boundaryApproach.x - door.x,
        boundaryApproach.y - door.y,
      ),
    }
  }
  const minimumDistance = Math.max(0, radiusM - clearanceAtDoor)
  let bestAngle = 0
  let bestDistance = Number.POSITIVE_INFINITY
  const baseStep = (Math.PI * 2) / APPROACH_ANGLE_SAMPLES
  const evaluate = (angle: number): number | null =>
    safeDistanceForAngle(
      geometry,
      door,
      angle,
      radiusM,
      minimumDistance,
    )
  for (let index = 0; index < APPROACH_ANGLE_SAMPLES; index += 1) {
    const angle = index * baseStep
    const distance = evaluate(angle)
    if (distance !== null && distance < bestDistance) {
      bestDistance = distance
      bestAngle = angle
    }
  }
  if (!Number.isFinite(bestDistance)) return null
  let searchStep = baseStep
  for (let round = 0; round < 3; round += 1) {
    const step = searchStep / 2
    let roundBestDistance = bestDistance
    let roundBestAngle = bestAngle
    for (let offset = -4; offset <= 4; offset += 1) {
      if (offset === 0) continue
      const angle = bestAngle + (offset * step) / 4
      const distance = evaluate(angle)
      if (distance !== null && distance < roundBestDistance) {
        roundBestDistance = distance
        roundBestAngle = angle
      }
    }
    bestDistance = roundBestDistance
    bestAngle = roundBestAngle
    searchStep /= 4
  }
  if (!Number.isFinite(bestDistance)) return null
  const directionX = Math.cos(bestAngle)
  const directionY = Math.sin(bestAngle)
  const bestPoint = {
    x: door.x + directionX * bestDistance,
    y: door.y + directionY * bestDistance,
  }
  if (!geometry.pointAllowed(bestPoint, radiusM)) return null
  if (!geometry.isSegmentClear(door, bestPoint, 0)) return null
  const distanceM = Math.hypot(
    bestPoint.x - door.x,
    bestPoint.y - door.y,
  )
  if (!Number.isFinite(distanceM) || distanceM > radiusM + 1e-9) {
    return null
  }
  return {
    approachPoint: bestPoint,
    distanceM,
  }
}

function findGridAnchorForApproach(
  grid: NavigationGrid,
  geometry: PreparedNavigationGeometry,
  approachPoint: Vec2,
  radiusM: number,
): number {
  const containing = containingCellIndex(grid, approachPoint)
  if (containing >= 0) {
    const baseRow = Math.floor(containing / grid.columns)
    const baseColumn = containing - baseRow * grid.columns
    const ringLimit = Math.min(
      8,
      Math.max(2, Math.ceil((radiusM * 2) / grid.cellSizeM) + 1),
    )
    const candidates: { index: number; distance: number }[] = []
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
        const dx = centerX - approachPoint.x
        const dy = centerY - approachPoint.y
        candidates.push({ index, distance: dx * dx + dy * dy })
      }
    }
    candidates.sort((left, right) => left.distance - right.distance)
    for (const candidate of candidates) {
      const anchor = cellCenter(grid, candidate.index)
      if (geometry.isSegmentClear(approachPoint, anchor, radiusM)) {
        return candidate.index
      }
    }
  }
  for (let index = 0; index < grid.cellCount; index += 1) {
    if (grid.weights[index]! <= 0) continue
    const anchor = cellCenter(grid, index)
    if (geometry.isSegmentClear(approachPoint, anchor, radiusM)) {
      return index
    }
  }
  return -1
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
    const approach = findClosestSafeApproach(
      grid,
      geometry,
      goalPosition,
      grid.radiusM,
    )
    if (
      !approach ||
      approach.distanceM > grid.radiusM + 1e-9 ||
      !geometry.pointAllowed(approach.approachPoint, grid.radiusM)
    ) {
      return unreachableField(
        goalPointId,
        goalPosition,
        'no_approach_point',
      )
    }
    approachPoint = approach.approachPoint
    approachDistanceM = approach.distanceM
    anchorCell = findGridAnchorForApproach(
      grid,
      geometry,
      approachPoint,
      grid.radiusM,
    )
    if (anchorCell < 0) {
      return unreachableField(
        goalPointId,
        goalPosition,
        'no_anchor_cell',
        approachPoint,
        approachDistanceM,
      )
    }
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
