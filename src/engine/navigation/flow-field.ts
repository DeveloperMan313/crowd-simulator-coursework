import type { Vec2 } from '@/models/common'
import type { PreparedNavigationGeometry } from './geometry-index'
import {
  DIAGONAL_STEP_FACTOR,
  DIRECTION_COUNT,
  DIRECTION_DX,
  DIRECTION_DY,
  FLOW_DIRECTION_GOAL,
  findAnchorCell,
  type NavigationGrid,
} from './grid'
import { isSupportedPoint } from '@/engine/geometry'

export type FlowFieldStatus = 'ready' | 'unreachable'

export type FlowFieldUnreachableReason =
  | 'invalid_goal_position'
  | 'goal_blocked'
  | 'no_anchor_cell'

export interface FlowField {
  readonly goalPointId: string
  readonly goalPosition: Vec2
  readonly status: FlowFieldStatus
  readonly unreachableReason: FlowFieldUnreachableReason | null
  readonly anchorCellIndex: number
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
): FlowField {
  return {
    goalPointId,
    goalPosition: { ...goalPosition },
    status: 'unreachable',
    unreachableReason: reason,
    anchorCellIndex: -1,
    directions: null,
    reachableCellCount: 0,
  }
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
  if (!geometry.pointAllowed(goalPosition, grid.radiusM)) {
    return unreachableField(goalPointId, goalPosition, 'goal_blocked')
  }
  const anchorCell =
    options.anchorCell !== undefined
      ? options.anchorCell
      : findAnchorCell(grid, geometry, goalPosition, grid.radiusM)
  if (anchorCell < 0) {
    return unreachableField(goalPointId, goalPosition, 'no_anchor_cell')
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
    directions,
    reachableCellCount,
  }
}
