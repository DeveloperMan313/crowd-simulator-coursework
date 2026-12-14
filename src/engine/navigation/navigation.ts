import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import {
  GEOMETRY_EPSILON,
  boundsClearance,
  checkPath,
  isSupportedPoint,
} from '@/engine/geometry'
import {
  buildFlowField,
  createFlowFieldWorkspace,
  type FlowField,
} from './flow-field'
import type { PreparedNavigationGeometry } from './geometry-index'
import {
  DIRECTION_COUNT,
  DIRECTION_DX,
  DIRECTION_DY,
  FLOW_DIRECTION_GOAL,
  FLOW_DIRECTION_NONE,
  cellCenter,
  cellCenterX,
  cellCenterY,
  containingCellIndex,
  createNavigationGrid,
  findAnchorCell,
  type GridOptions,
  type NavigationGrid,
} from './grid'

export interface NavigationParticipant {
  readonly radiusM: number
  readonly active?: boolean
}

export interface NavigationPreparationInput {
  readonly map: MapEntity
  readonly activeParticipants: readonly NavigationParticipant[]
  /** Используемые точки-цели; по умолчанию все точки карты. */
  readonly goalPointIds?: readonly string[]
}

export interface NavigationProgress {
  readonly phase: 'grid' | 'fields' | 'complete'
  readonly completed: number
  readonly total: number
  readonly fraction: number
  readonly goalPointId?: string
}

export interface NavigationOptions extends GridOptions {
  readonly onProgress?: (progress: NavigationProgress) => void
}

export interface NavigationDirectionSample {
  readonly status: 'ok' | 'unreachable'
  /** Единичный вектор или (0, 0), если пути нет / агент уже в цели. */
  readonly direction: Vec2
  readonly cellIndex: number
  readonly atGoal: boolean
}

export interface NavigationRoute {
  readonly goalPointId: string
  readonly status: 'ok' | 'unreachable'
  /** Полный маршрут от старта до точки-цели; пуст для недостижимой цели. */
  readonly points: Vec2[]
  /** Геометрическая длина ломаной в метрах (без штрафов стоимости). */
  readonly lengthM: number
  readonly direct: boolean
}

export interface NavigationMemoryEstimate {
  readonly gridBytes: number
  readonly fieldBytes: number
  readonly totalBytes: number
  readonly goalCount: number
  readonly readyFieldCount: number
  readonly unreachableFieldCount: number
  readonly bytesPerCellPerField: number
  readonly preparationWorkspaceBytes: number
}

export interface NavigationSystem {
  readonly map: MapEntity
  readonly grid: NavigationGrid
  readonly maxRadiusM: number
  readonly cellSizeM: number
  readonly goalPointIds: readonly string[]
  readonly fields: ReadonlyMap<string, FlowField>
  readonly unreachableGoalIds: readonly string[]
  readonly unreachableGoalCount: number
  /** Число запросов маршрута, вернувших «Цель недоступна», с последнего сброса. */
  readonly unreachableQueryCount: number
  getField(goalPointId: string): FlowField | undefined
  sampleDirection(goalPointId: string, position: Vec2): NavigationDirectionSample
  getRoute(goalPointId: string, startPosition: Vec2): NavigationRoute
  getRouteLength(goalPointId: string, startPosition: Vec2): number | null
  resetCounters(): void
}

const DIRECTION_VECTOR_X = DIRECTION_DX.map(
  (dx, index) => dx / (index % 2 === 0 ? 1 : Math.SQRT2),
)
const DIRECTION_VECTOR_Y = DIRECTION_DY.map(
  (dy, index) => dy / (index % 2 === 0 ? 1 : Math.SQRT2),
)

const UNREACHABLE_DIRECTION: NavigationDirectionSample = {
  status: 'unreachable',
  direction: { x: 0, y: 0 },
  cellIndex: -1,
  atGoal: false,
}

function clonePoint(point: Vec2): Vec2 {
  return { x: point.x, y: point.y }
}

function distanceSquared(first: Vec2, second: Vec2): number {
  const dx = first.x - second.x
  const dy = first.y - second.y
  return dx * dx + dy * dy
}

export function resolveMaxActiveRadius(
  participants: readonly NavigationParticipant[],
): number {
  let maximum = -1
  let count = 0
  for (const participant of participants) {
    if (participant.active === false) continue
    const radius = participant.radiusM
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(
        'Радиус активного участника должен быть положительным конечным числом',
      )
    }
    count += 1
    if (radius > maximum) maximum = radius
  }
  if (count === 0) {
    throw new RangeError('Нет активных участников для построения навигации')
  }
  return maximum
}

/** Проверка прямой видимости цели диском радиуса radius через публичную геометрию. */
export function isDirectPathClear(
  map: MapEntity,
  from: Vec2,
  to: Vec2,
  radius: number,
): boolean {
  return checkPath(map, from, to, radius).allowed
}

interface InterpolationNode {
  readonly index: number
  readonly column: number
  readonly row: number
  readonly weight: number
}

function interpolationNodes(
  grid: NavigationGrid,
  point: Vec2,
): InterpolationNode[] {
  const gx = (point.x - grid.bounds.x) / grid.cellSizeM - 0.5
  const gy = (point.y - grid.bounds.y) / grid.cellSizeM - 0.5
  const maxColumn = grid.columns - 1
  const maxRow = grid.rows - 1

  let column0: number
  let column1: number
  let tx: number
  if (gx <= 0) {
    column0 = 0
    column1 = 0
    tx = 0
  } else if (gx >= maxColumn) {
    column0 = maxColumn
    column1 = maxColumn
    tx = 0
  } else {
    column0 = Math.floor(gx)
    tx = gx - column0
    column1 = tx > 0 ? column0 + 1 : column0
  }

  let row0: number
  let row1: number
  let ty: number
  if (gy <= 0) {
    row0 = 0
    row1 = 0
    ty = 0
  } else if (gy >= maxRow) {
    row0 = maxRow
    row1 = maxRow
    ty = 0
  } else {
    row0 = Math.floor(gy)
    ty = gy - row0
    row1 = ty > 0 ? row0 + 1 : row0
  }

  const xValues: readonly { column: number; weight: number }[] =
    column0 === column1
      ? [{ column: column0, weight: 1 }]
      : [
          { column: column0, weight: 1 - tx },
          { column: column1, weight: tx },
        ]
  const yValues: readonly { row: number; weight: number }[] =
    row0 === row1
      ? [{ row: row0, weight: 1 }]
      : [
          { row: row0, weight: 1 - ty },
          { row: row1, weight: ty },
        ]

  const nodes: InterpolationNode[] = []
  for (const xValue of xValues) {
    for (const yValue of yValues) {
      const weight = xValue.weight * yValue.weight
      if (weight <= 0) continue
      nodes.push({
        index: yValue.row * grid.columns + xValue.column,
        column: xValue.column,
        row: yValue.row,
        weight,
      })
    }
  }
  return nodes
}

function normalizedDirection(
  x: number,
  y: number,
): Vec2 | null {
  const length = Math.hypot(x, y)
  if (!Number.isFinite(length) || length <= 1e-12) return null
  return { x: x / length, y: y / length }
}

function cellDirectionVector(
  grid: NavigationGrid,
  field: FlowField,
  code: number,
  node: InterpolationNode,
  position: Vec2,
): Vec2 | null {
  if (code === FLOW_DIRECTION_GOAL) {
    const center = {
      x: cellCenterX(grid, node.column),
      y: cellCenterY(grid, node.row),
    }
    const fromCenter = normalizedDirection(
      field.goalPosition.x - center.x,
      field.goalPosition.y - center.y,
    )
    if (fromCenter) return fromCenter
    return normalizedDirection(
      field.goalPosition.x - position.x,
      field.goalPosition.y - position.y,
    )
  }
  const direction = code - 1
  if (direction < 0 || direction >= DIRECTION_COUNT) return null
  return {
    x: DIRECTION_VECTOR_X[direction]!,
    y: DIRECTION_VECTOR_Y[direction]!,
  }
}

function sampleDirectionForSystem(
  system: NavigationSystemImpl,
  field: FlowField,
  position: Vec2,
): NavigationDirectionSample {
  if (field.status !== 'ready' || !field.directions) {
    return UNREACHABLE_DIRECTION
  }
  if (!isSupportedPoint(position)) return UNREACHABLE_DIRECTION
  const { grid, geometry } = system
  const radius = grid.radiusM
  const boundary = boundsClearance(grid.bounds, position)
  if (
    !Number.isFinite(boundary) ||
    boundary <= radius + GEOMETRY_EPSILON
  ) {
    return UNREACHABLE_DIRECTION
  }
  const baseCell = containingCellIndex(grid, position)
  if (baseCell < 0) return UNREACHABLE_DIRECTION
  const goalDistanceSquared = distanceSquared(position, field.goalPosition)
  if (goalDistanceSquared <= 1e-18) {
    return {
      status: 'ok',
      direction: { x: 0, y: 0 },
      cellIndex: baseCell,
      atGoal: true,
    }
  }
  if (geometry.segmentCount === 0) {
    const direct = normalizedDirection(
      field.goalPosition.x - position.x,
      field.goalPosition.y - position.y,
    )
    if (direct) {
      return {
        status: 'ok',
        direction: direct,
        cellIndex: baseCell,
        atGoal: false,
      }
    }
  }

  const nodes = interpolationNodes(grid, position)
  let needsExactCheck = grid.nearWall[baseCell] === 1
  if (!needsExactCheck) {
    for (const node of nodes) {
      if (grid.nearWall[node.index] === 1) {
        needsExactCheck = true
        break
      }
    }
  }

  if (needsExactCheck) {
    if (!geometry.pointAllowed(position, radius)) {
      return UNREACHABLE_DIRECTION
    }
    const directX = field.goalPosition.x - position.x
    const directY = field.goalPosition.y - position.y
    if (geometry.isSegmentClear(position, field.goalPosition, radius)) {
      const direct = normalizedDirection(directX, directY)
      if (direct) {
        return {
          status: 'ok',
          direction: direct,
          cellIndex: baseCell,
          atGoal: false,
        }
      }
    }
  }

  let vectorX = 0
  let vectorY = 0
  let totalWeight = 0
  for (const node of nodes) {
    const code = field.directions[node.index]!
    if (code === FLOW_DIRECTION_NONE) continue
    if (needsExactCheck) {
      const center = {
        x: cellCenterX(grid, node.column),
        y: cellCenterY(grid, node.row),
      }
      if (!geometry.isSegmentClear(position, center, radius)) continue
      if (code === FLOW_DIRECTION_GOAL) {
        const toAnchor = normalizedDirection(
          center.x - position.x,
          center.y - position.y,
        )
        if (!toAnchor) continue
        vectorX += toAnchor.x * node.weight
        vectorY += toAnchor.y * node.weight
        totalWeight += node.weight
        continue
      }
    }
    const vector = cellDirectionVector(grid, field, code, node, position)
    if (!vector) continue
    vectorX += vector.x * node.weight
    vectorY += vector.y * node.weight
    totalWeight += node.weight
  }
  if (totalWeight <= 0) return UNREACHABLE_DIRECTION
  const direction = normalizedDirection(vectorX, vectorY)
  if (!direction) return UNREACHABLE_DIRECTION
  return {
    status: 'ok',
    direction,
    cellIndex: baseCell,
    atGoal: false,
  }
}

function traceCellPath(
  system: NavigationSystemImpl,
  field: FlowField,
  startAnchor: number,
  startPosition: Vec2,
): Vec2[] | null {
  const { grid } = system
  const directions = field.directions
  if (!directions) return null
  const points: Vec2[] = [clonePoint(startPosition)]
  const anchorCenter = cellCenter(grid, startAnchor)
  if (distanceSquared(points[0]!, anchorCenter) > 1e-18) {
    points.push(anchorCenter)
  }
  let current = startAnchor
  const maximumSteps = grid.cellCount + 1
  for (let step = 0; step < maximumSteps; step += 1) {
    const code: number = directions[current] ?? FLOW_DIRECTION_NONE
    if (code === FLOW_DIRECTION_GOAL) {
      const last = points[points.length - 1]!
      if (distanceSquared(last, field.goalPosition) > 1e-18) {
        points.push(clonePoint(field.goalPosition))
      }
      return points
    }
    if (code === FLOW_DIRECTION_NONE) return null
    const direction: number = code - 1
    const column: number = current % grid.columns
    const row: number = (current - column) / grid.columns
    const targetColumn: number = column + (DIRECTION_DX[direction] ?? 0)
    const targetRow: number = row + (DIRECTION_DY[direction] ?? 0)
    if (
      targetColumn < 0 ||
      targetColumn >= grid.columns ||
      targetRow < 0 ||
      targetRow >= grid.rows
    ) {
      return null
    }
    const next = targetRow * grid.columns + targetColumn
    if (directions[next] === FLOW_DIRECTION_NONE) return null
    const centerX = cellCenterX(grid, targetColumn)
    const centerY = cellCenterY(grid, targetRow)
    const last = points[points.length - 1]!
    if (
      last.x !== centerX ||
      last.y !== centerY
    ) {
      points.push({ x: centerX, y: centerY })
    }
    current = next
  }
  return null
}

function simplifyRoute(
  system: NavigationSystemImpl,
  points: readonly Vec2[],
): Vec2[] {
  if (points.length <= 2) return points.map(clonePoint)
  const { geometry, grid } = system
  const kept: Vec2[] = [clonePoint(points[0]!)]
  let index = 0
  while (index < points.length - 1) {
    let furthest = index + 1
    for (let candidate = points.length - 1; candidate > index + 1; candidate -= 1) {
      if (
        geometry.isSegmentClear(
          points[index]!,
          points[candidate]!,
          grid.radiusM,
        )
      ) {
        furthest = candidate
        break
      }
    }
    kept.push(clonePoint(points[furthest]!))
    index = furthest
  }
  return kept
}

function routeLength(points: readonly Vec2[]): number {
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!
    const current = points[index]!
    length += Math.hypot(current.x - previous.x, current.y - previous.y)
  }
  return Number.isFinite(length) ? length : 0
}

class NavigationSystemImpl implements NavigationSystem {
  readonly map: MapEntity
  readonly grid: NavigationGrid
  readonly maxRadiusM: number
  readonly cellSizeM: number
  readonly goalPointIds: readonly string[]
  readonly fields: ReadonlyMap<string, FlowField>
  readonly unreachableGoalIds: readonly string[]
  readonly unreachableGoalCount: number
  private _unreachableQueryCount = 0
  readonly geometry: PreparedNavigationGeometry

  constructor(
    map: MapEntity,
    grid: NavigationGrid,
    geometry: PreparedNavigationGeometry,
    fields: ReadonlyMap<string, FlowField>,
    goalPointIds: readonly string[],
    unreachableGoalIds: readonly string[],
    maxRadiusM: number,
  ) {
    this.map = map
    this.grid = grid
    this.geometry = geometry
    this.fields = fields
    this.goalPointIds = goalPointIds
    this.unreachableGoalIds = unreachableGoalIds
    this.unreachableGoalCount = unreachableGoalIds.length
    this.maxRadiusM = maxRadiusM
    this.cellSizeM = grid.cellSizeM
  }

  get unreachableQueryCount(): number {
    return this._unreachableQueryCount
  }

  resetCounters(): void {
    this._unreachableQueryCount = 0
  }

  getField(goalPointId: string): FlowField | undefined {
    return this.fields.get(goalPointId)
  }

  sampleDirection(
    goalPointId: string,
    position: Vec2,
  ): NavigationDirectionSample {
    const field = this.requireField(goalPointId)
    return sampleDirectionForSystem(this, field, position)
  }

  getRoute(goalPointId: string, startPosition: Vec2): NavigationRoute {
    const field = this.requireField(goalPointId)
    const unreachable = (): NavigationRoute => {
      this._unreachableQueryCount += 1
      return {
        goalPointId,
        status: 'unreachable',
        points: [],
        lengthM: 0,
        direct: false,
      }
    }
    if (field.status !== 'ready' || !field.directions) {
      return unreachable()
    }
    if (!isSupportedPoint(startPosition)) return unreachable()
    const radius = this.grid.radiusM
    if (!this.geometry.pointAllowed(startPosition, radius)) {
      return unreachable()
    }

    const directDistance = Math.hypot(
      field.goalPosition.x - startPosition.x,
      field.goalPosition.y - startPosition.y,
    )
    if (directDistance <= 1e-9) {
      return {
        goalPointId,
        status: 'ok',
        points: [clonePoint(startPosition)],
        lengthM: 0,
        direct: true,
      }
    }
    if (this.geometry.isSegmentClear(startPosition, field.goalPosition, radius)) {
      const points = [clonePoint(startPosition), clonePoint(field.goalPosition)]
      return {
        goalPointId,
        status: 'ok',
        points,
        lengthM: directDistance,
        direct: true,
      }
    }

    const directions = field.directions
    const startAnchor = findAnchorCell(
      this.grid,
      this.geometry,
      startPosition,
      radius,
      (index) => directions[index] !== FLOW_DIRECTION_NONE,
    )
    if (startAnchor < 0) return unreachable()
    const cellPath = traceCellPath(this, field, startAnchor, startPosition)
    if (!cellPath) return unreachable()
    const simplified = simplifyRoute(this, cellPath)
    const lengthM = routeLength(simplified)
    if (!Number.isFinite(lengthM) || simplified.length === 0) {
      return unreachable()
    }
    return {
      goalPointId,
      status: 'ok',
      points: simplified,
      lengthM,
      direct: false,
    }
  }

  getRouteLength(goalPointId: string, startPosition: Vec2): number | null {
    const route = this.getRoute(goalPointId, startPosition)
    return route.status === 'ok' ? route.lengthM : null
  }

  private requireField(goalPointId: string): FlowField {
    const field = this.fields.get(goalPointId)
    if (!field) {
      throw new RangeError(
        `Поле для точки-цели «${goalPointId}» не подготовлено`,
      )
    }
    return field
  }
}

interface GoalEntry {
  readonly id: string
  readonly position: Vec2
}

function resolveGoalEntries(
  map: MapEntity,
  goalPointIds: readonly string[] | undefined,
): GoalEntry[] {
  const ids =
    goalPointIds !== undefined
      ? goalPointIds
      : map.points.map((point) => point.id)
  const pointsById = new Map(map.points.map((point) => [point.id, point]))
  const seen = new Set<string>()
  const result: GoalEntry[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const point = pointsById.get(id)
    if (!point) {
      throw new Error(`Точка-цель «${id}» не найдена на карте`)
    }
    result.push({ id: point.id, position: point.position })
  }
  return result
}

export function* createNavigationPreparation(
  input: NavigationPreparationInput,
  options: NavigationOptions = {},
): Generator<NavigationProgress, NavigationSystem, void> {
  const maxRadiusM = resolveMaxActiveRadius(input.activeParticipants)
  const goalEntries = resolveGoalEntries(input.map, input.goalPointIds)
  const builder = createNavigationGrid(input.map, maxRadiusM, options)
  const { grid, geometry } = builder
  const chunkRows = Math.max(1, Math.ceil(grid.rows / 16))
  const costChunks = Math.ceil(grid.rows / chunkRows)
  const transitionChunks = costChunks
  const total = costChunks + transitionChunks + goalEntries.length
  let completed = 0

  const progress = (
    phase: NavigationProgress['phase'],
    goalPointId?: string,
  ): NavigationProgress => ({
    phase,
    completed,
    total,
    fraction: total === 0 ? 1 : completed / total,
    ...(goalPointId !== undefined ? { goalPointId } : {}),
  })

  yield progress('grid')
  for (let start = 0; start < grid.rows; start += chunkRows) {
    builder.buildCostRows(start, start + chunkRows)
    completed += 1
    yield progress('grid')
  }
  for (let start = 0; start < grid.rows; start += chunkRows) {
    builder.buildTransitionRows(start, start + chunkRows)
    completed += 1
    yield progress('grid')
  }

  const workspace = createFlowFieldWorkspace(grid.cellCount)
  const fields = new Map<string, FlowField>()
  const unreachableGoalIds: string[] = []
  for (const goal of goalEntries) {
    const field = buildFlowField(
      grid,
      geometry,
      workspace,
      goal.id,
      goal.position,
    )
    fields.set(goal.id, field)
    if (field.status === 'unreachable') {
      unreachableGoalIds.push(goal.id)
    }
    completed += 1
    yield progress('fields', goal.id)
  }

  const goalPointIds = goalEntries.map((entry) => entry.id)
  const system = new NavigationSystemImpl(
    input.map,
    grid,
    geometry,
    fields,
    goalPointIds,
    unreachableGoalIds,
    maxRadiusM,
  )
  yield progress('complete')
  return system
}

export function prepareNavigation(
  input: NavigationPreparationInput,
  options: NavigationOptions = {},
): NavigationSystem {
  const iterator = createNavigationPreparation(input, options)
  let next = iterator.next()
  while (!next.done) {
    options.onProgress?.(next.value)
    next = iterator.next()
  }
  return next.value
}

export function estimateNavigationMemory(
  system: NavigationSystem,
): NavigationMemoryEstimate {
  const gridBytes =
    system.grid.weights.byteLength +
    system.grid.transitions.byteLength +
    system.grid.nearWall.byteLength
  let fieldBytes = 0
  let readyFieldCount = 0
  let unreachableFieldCount = 0
  for (const field of system.fields.values()) {
    if (field.status === 'ready' && field.directions) {
      readyFieldCount += 1
      fieldBytes += field.directions.byteLength
    } else {
      unreachableFieldCount += 1
    }
  }
  return {
    gridBytes,
    fieldBytes,
    totalBytes: gridBytes + fieldBytes,
    goalCount: system.fields.size,
    readyFieldCount,
    unreachableFieldCount,
    bytesPerCellPerField: 1,
    preparationWorkspaceBytes: system.grid.cellCount * (8 + 4 + 4),
  }
}
