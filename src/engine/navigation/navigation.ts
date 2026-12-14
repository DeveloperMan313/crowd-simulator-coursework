import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import {
  GEOMETRY_EPSILON,
  MAX_SUPPORTED_COORDINATE,
  checkPath,
  isSupportedPoint,
} from '@/engine/geometry'
import {
  buildFlowField,
  createFlowFieldWorkspace,
  type FlowField,
  type FlowFieldUnreachableReason,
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

export type NavigationQueryReason =
  | FlowFieldUnreachableReason
  | 'position_blocked'
  | 'route_not_found'
  | 'no_local_anchor'
  | 'agent_too_small_for_common_approach'

export interface NavigationDirectionSample {
  readonly status: 'ok' | 'unreachable'
  /** Единичный вектор или (0, 0), если пути нет / агент уже в цели. */
  readonly direction: Vec2
  readonly cellIndex: number
  readonly atGoal: boolean
  readonly reason: NavigationQueryReason | null
}

export interface NavigationRoute {
  readonly goalPointId: string
  readonly status: 'ok' | 'unreachable'
  /** Полный маршрут от старта до точки-цели/безопасного подхода; пуст при отказе. */
  readonly points: Vec2[]
  /** Геометрическая длина ломаной в метрах (без штрафов стоимости). */
  readonly lengthM: number
  readonly direct: boolean
  readonly reason: NavigationQueryReason | null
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

export const NAVIGATION_SAMPLE_UNREACHABLE = 0 as const
export const NAVIGATION_SAMPLE_OK = 1 as const
export const NAVIGATION_SAMPLE_AT_GOAL = 2 as const
export const NAVIGATION_SAMPLE_AGENT_TOO_SMALL = 3 as const

export type NavigationSampleCode =
  | typeof NAVIGATION_SAMPLE_UNREACHABLE
  | typeof NAVIGATION_SAMPLE_OK
  | typeof NAVIGATION_SAMPLE_AT_GOAL
  | typeof NAVIGATION_SAMPLE_AGENT_TOO_SMALL

export type NavigationDirectionBuffer = Float32Array | Float64Array

export interface NavigationGoalHandle {
  readonly goalPointId: string
  readonly field: FlowField
  readonly approachPoint: Vec2 | null
  readonly approachDistanceM: number
  /**
   * Пишет единичное направление в directions[offset * 2] и [offset * 2 + 1].
   * Возвращает код статуса: UNREACHABLE/OK/AT_GOAL/AGENT_TOO_SMALL.
   */
  sampleDirectionInto(
    positionX: number,
    positionY: number,
    agentRadiusM: number,
    directions: NavigationDirectionBuffer,
    offset?: number,
    cellIndices?: Int32Array,
  ): NavigationSampleCode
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
  getGoalHandle(goalPointId: string): NavigationGoalHandle
  sampleDirection(
    goalPointId: string,
    position: Vec2,
    agentRadiusM?: number,
  ): NavigationDirectionSample
  /** Оптимизированный путь без выделения объектов на запрос. */
  sampleDirectionInto(
    goalPointId: string,
    positionX: number,
    positionY: number,
    agentRadiusM: number,
    directions: NavigationDirectionBuffer,
    offset?: number,
    cellIndices?: Int32Array,
  ): NavigationSampleCode
  getRoute(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM?: number,
  ): NavigationRoute
  getRouteLength(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM?: number,
  ): number | null
  resetCounters(): void
}

const DIRECTION_VECTOR_X = new Float64Array(
  DIRECTION_DX.map(
    (dx, index) => dx / (index % 2 === 0 ? 1 : Math.SQRT2),
  ),
)
const DIRECTION_VECTOR_Y = new Float64Array(
  DIRECTION_DY.map(
    (dy, index) => dy / (index % 2 === 0 ? 1 : Math.SQRT2),
  ),
)

const SAMPLE_PROBE_FACTOR = 0.5
const SCRATCH_DIRECTIONS = new Float64Array(2)
const SCRATCH_CELL = new Int32Array(1)

function clonePoint(point: Vec2): Vec2 {
  return { x: point.x, y: point.y }
}

function distanceSquared(first: Vec2, second: Vec2): number {
  const dx = first.x - second.x
  const dy = first.y - second.y
  return dx * dx + dy * dy
}

function writeZeroDirection(
  output: NavigationDirectionBuffer,
  outputIndex: number,
): void {
  output[outputIndex] = 0
  output[outputIndex + 1] = 0
}

function validateAgentRadius(agentRadiusM: number): void {
  if (!Number.isFinite(agentRadiusM) || agentRadiusM < 0) {
    throw new RangeError(
      'Радиус конкретного агента должен быть неотрицательным конечным числом',
    )
  }
}

function prepareOutputOffset(
  directions: NavigationDirectionBuffer,
  offset: number,
  cellIndices: Int32Array | undefined,
): number {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new RangeError('Смещение буфера результата должно быть целым неотрицательным')
  }
  const outputIndex = offset * 2
  if (outputIndex + 1 >= directions.length) {
    throw new RangeError('Буфер направлений слишком мал для указанного смещения')
  }
  if (cellIndices && offset >= cellIndices.length) {
    throw new RangeError('Буфер индексов ячеек слишком мал для указанного смещения')
  }
  return outputIndex
}

function insideBoundsForRadius(
  grid: NavigationGrid,
  x: number,
  y: number,
  radiusM: number,
): boolean {
  const limit = radiusM + GEOMETRY_EPSILON
  const fromLeft = x - grid.bounds.x
  const fromBottom = y - grid.bounds.y
  return (
    fromLeft > limit &&
    grid.bounds.width - fromLeft > limit &&
    fromBottom > limit &&
    grid.bounds.height - fromBottom > limit
  )
}

function scalarCellIndex(
  grid: NavigationGrid,
  x: number,
  y: number,
): number {
  const left = grid.bounds.x
  const bottom = grid.bounds.y
  if (
    x < left ||
    x > left + grid.bounds.width ||
    y < bottom ||
    y > bottom + grid.bounds.height
  ) {
    return -1
  }
  const rawColumn = Math.floor((x - left) / grid.cellSizeM)
  const rawRow = Math.floor((y - bottom) / grid.cellSizeM)
  const column = Math.min(Math.max(rawColumn, 0), grid.columns - 1)
  const row = Math.min(Math.max(rawRow, 0), grid.rows - 1)
  return row * grid.columns + column
}

interface SampleContext {
  readonly grid: NavigationGrid
  readonly geometry: PreparedNavigationGeometry
}

const gridComponentCache = new WeakMap<NavigationGrid, Int32Array>()

function getGridComponents(grid: NavigationGrid): Int32Array {
  const cached = gridComponentCache.get(grid)
  if (cached) return cached
  const components = new Int32Array(grid.cellCount)
  components.fill(-1)
  const stack = new Int32Array(grid.cellCount)
  let label = 0
  for (let start = 0; start < grid.cellCount; start += 1) {
    if (grid.weights[start]! <= 0 || components[start] !== -1) continue
    components[start] = label
    let stackSize = 1
    stack[0] = start
    while (stackSize > 0) {
      stackSize -= 1
      const current = stack[stackSize]!
      const mask = grid.transitions[current]!
      if (mask === 0) continue
      const column = current % grid.columns
      const row = (current - column) / grid.columns
      for (let direction = 0; direction < DIRECTION_COUNT; direction += 1) {
        if ((mask & (1 << direction)) === 0) continue
        const targetColumn = column + (DIRECTION_DX[direction] ?? 0)
        const targetRow = row + (DIRECTION_DY[direction] ?? 0)
        if (
          targetColumn < 0 ||
          targetColumn >= grid.columns ||
          targetRow < 0 ||
          targetRow >= grid.rows
        ) {
          continue
        }
        const neighbor = targetRow * grid.columns + targetColumn
        if (grid.weights[neighbor]! <= 0) continue
        if (components[neighbor] !== -1) continue
        components[neighbor] = label
        stack[stackSize] = neighbor
        stackSize += 1
      }
    }
    label += 1
  }
  gridComponentCache.set(grid, components)
  return components
}

function isProbeSafe(
  context: SampleContext,
  x: number,
  y: number,
  directionX: number,
  directionY: number,
  radiusM: number,
  probeDistance = context.grid.cellSizeM * SAMPLE_PROBE_FACTOR,
): boolean {
  const endX = x + directionX * probeDistance
  const endY = y + directionY * probeDistance
  if (!insideBoundsForRadius(context.grid, endX, endY, radiusM)) {
    return false
  }
  return context.geometry.isSegmentClear(
    { x, y },
    { x: endX, y: endY },
    radiusM,
  )
}

function directionToPoint(
  x: number,
  y: number,
  target: Vec2,
): { x: number; y: number; length: number } {
  const dx = target.x - x
  const dy = target.y - y
  const length = Math.sqrt(dx * dx + dy * dy)
  if (!Number.isFinite(length) || length <= 1e-12) {
    return { x: 0, y: 0, length: 0 }
  }
  return { x: dx / length, y: dy / length, length }
}

function sampleFieldUnavailable(
  context: SampleContext,
  field: FlowField,
  x: number,
  y: number,
  agentRadiusM: number,
  output: NavigationDirectionBuffer,
  outputIndex: number,
  offset: number,
  cellIndices: Int32Array | undefined,
): NavigationSampleCode {
  writeZeroDirection(output, outputIndex)
  const cellIndex = scalarCellIndex(context.grid, x, y)
  if (cellIndices) cellIndices[offset] = cellIndex
  const approach = field.approachPoint
  if (!approach) return NAVIGATION_SAMPLE_UNREACHABLE
  if (agentRadiusM + 1e-9 < field.approachDistanceM) {
    return NAVIGATION_SAMPLE_AGENT_TOO_SMALL
  }
  if (!insideBoundsForRadius(context.grid, x, y, context.grid.radiusM)) {
    return NAVIGATION_SAMPLE_UNREACHABLE
  }
  const position = { x, y }
  if (!context.geometry.pointAllowed(position, context.grid.radiusM)) {
    return NAVIGATION_SAMPLE_UNREACHABLE
  }
  if (!context.geometry.isSegmentClear(position, approach, context.grid.radiusM)) {
    return NAVIGATION_SAMPLE_UNREACHABLE
  }
  const direction = directionToPoint(x, y, approach)
  if (direction.length === 0) return NAVIGATION_SAMPLE_UNREACHABLE
  output[outputIndex] = direction.x
  output[outputIndex + 1] = direction.y
  return NAVIGATION_SAMPLE_OK
}

interface LocalRecoveryAnchor {
  readonly anchorCell: number
  readonly directionX: number
  readonly directionY: number
}

interface RecoveryExit {
  readonly point: Vec2
  readonly distanceM: number
}

const RECOVERY_ANGLE_SAMPLES = 48
const RECOVERY_RAY_SAMPLES = 12
const RECOVERY_BINARY_STEPS = 24
const RECOVERY_AMBIGUITY_RELATIVE = 1e-4
const RECOVERY_CLEARANCE_MARGIN = GEOMETRY_EPSILON * 256

function recoveryRaySafe(
  context: SampleContext,
  position: Vec2,
  directionX: number,
  directionY: number,
  distance: number,
  agentRadiusM: number,
): boolean {
  const point = {
    x: position.x + directionX * distance,
    y: position.y + directionY * distance,
  }
  if (
    !context.geometry.pointAllowed(
      point,
      context.grid.radiusM + RECOVERY_CLEARANCE_MARGIN,
    )
  ) {
    return false
  }
  return context.geometry.isSegmentClear(position, point, agentRadiusM)
}

function recoveryExitForAngle(
  context: SampleContext,
  position: Vec2,
  angle: number,
  agentRadiusM: number,
  minimumDistance: number,
  maximumDistance: number,
): RecoveryExit | null {
  if (minimumDistance > maximumDistance + 1e-12) return null
  const directionX = Math.cos(angle)
  const directionY = Math.sin(angle)
  if (
    recoveryRaySafe(
      context,
      position,
      directionX,
      directionY,
      minimumDistance,
      agentRadiusM,
    )
  ) {
    return {
      point: {
        x: position.x + directionX * minimumDistance,
        y: position.y + directionY * minimumDistance,
      },
      distanceM: minimumDistance,
    }
  }
  if (maximumDistance - minimumDistance <= 1e-12) return null
  let previousDistance = minimumDistance
  let safeDistance = Number.POSITIVE_INFINITY
  for (let sample = 1; sample <= RECOVERY_RAY_SAMPLES; sample += 1) {
    const distance =
      minimumDistance +
      ((maximumDistance - minimumDistance) * sample) / RECOVERY_RAY_SAMPLES
    if (
      recoveryRaySafe(
        context,
        position,
        directionX,
        directionY,
        distance,
        agentRadiusM,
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
  for (let iteration = 0; iteration < RECOVERY_BINARY_STEPS; iteration += 1) {
    const middle = (low + high) / 2
    if (
      recoveryRaySafe(
        context,
        position,
        directionX,
        directionY,
        middle,
        agentRadiusM,
      )
    ) {
      high = middle
    } else {
      low = middle
    }
  }
  if (
    !recoveryRaySafe(
      context,
      position,
      directionX,
      directionY,
      high,
      agentRadiusM,
    )
  ) {
    return null
  }
  return {
    point: {
      x: position.x + directionX * high,
      y: position.y + directionY * high,
    },
    distanceM: high,
  }
}

function straightFeatureExit(
  context: SampleContext,
  position: Vec2,
  agentRadiusM: number,
  clearanceAtPosition: number,
): RecoveryExit | null {
  const { grid, geometry } = context
  const feature = geometry.nearestStraightFeature(position)
  if (!feature) return null
  const distanceScale = Math.max(1, clearanceAtPosition)
  if (
    Math.abs(feature.distance - clearanceAtPosition) >
    1e-9 * distanceScale
  ) {
    return null
  }
  // Быстрый путь допустим только для направления, которое совпадает с одной
  // из опорных ортогоналей дискретного поиска; иначе результат мог бы
  // отличаться от полного перебора.
  const baseStep = (Math.PI * 2) / RECOVERY_ANGLE_SAMPLES
  const angle = Math.atan2(feature.normalY, feature.normalX)
  const index = Math.round(angle / baseStep)
  const sampleAngle = index * baseStep
  const sampleX = Math.cos(sampleAngle)
  const sampleY = Math.sin(sampleAngle)
  if (
    Math.abs(feature.normalX * sampleY - feature.normalY * sampleX) >
      1e-12 ||
    feature.normalX * sampleX + feature.normalY * sampleY <
      0.999999999999
  ) {
    return null
  }
  const targetClearance =
    grid.radiusM +
    RECOVERY_CLEARANCE_MARGIN +
    GEOMETRY_EPSILON * 2
  const distance = targetClearance - clearanceAtPosition
  if (!(distance > 0) || !Number.isFinite(distance)) return null
  const point = {
    x: position.x + feature.normalX * distance,
    y: position.y + feature.normalY * distance,
  }
  if (
    !geometry.pointAllowed(
      point,
      grid.radiusM + RECOVERY_CLEARANCE_MARGIN,
    )
  ) {
    return null
  }
  if (!geometry.isSegmentClear(position, point, agentRadiusM)) {
    return null
  }
  return {
    point,
    distanceM: distance,
  }
}

function findNearestCommonSafeExit(
  context: SampleContext,
  position: Vec2,
  agentRadiusM: number,
): RecoveryExit | null {
  const { grid, geometry } = context
  const commonRadius = grid.radiusM
  if (agentRadiusM >= commonRadius) return null
  if (!geometry.pointAllowed(position, agentRadiusM)) return null
  const measurement = geometry.measurePoint(position, 0)
  if (!measurement.allowed) return null
  const clearanceAtPosition = measurement.clearance
  if (clearanceAtPosition > commonRadius + GEOMETRY_EPSILON) return null
  const maximumDistance =
    commonRadius -
    agentRadiusM +
    grid.cellSizeM * Math.SQRT2 +
    GEOMETRY_EPSILON +
    RECOVERY_CLEARANCE_MARGIN
  const minimumDistance = Math.max(
    0,
    commonRadius - clearanceAtPosition - GEOMETRY_EPSILON,
  )
  if (maximumDistance < minimumDistance) return null
  const fastExit = straightFeatureExit(
    context,
    position,
    agentRadiusM,
    clearanceAtPosition,
  )
  if (fastExit) return fastExit
  const baseStep = (Math.PI * 2) / RECOVERY_ANGLE_SAMPLES
  const initial: {
    angle: number
    exit: RecoveryExit
  }[] = []
  let bestAngle = 0
  let bestExit: RecoveryExit | null = null
  const evaluate: (angle: number) => RecoveryExit | null = (angle) =>
    recoveryExitForAngle(
      context,
      position,
      angle,
      agentRadiusM,
      minimumDistance,
      maximumDistance,
    )
  for (let index = 0; index < RECOVERY_ANGLE_SAMPLES; index += 1) {
    const angle = index * baseStep
    const exit = evaluate(angle)
    if (!exit) continue
    initial.push({ angle, exit })
    if (!bestExit || exit.distanceM < bestExit.distanceM) {
      bestExit = exit
      bestAngle = angle
    }
  }
  if (!bestExit) return null
  let searchStep = baseStep
  let refinedExit: RecoveryExit = bestExit
  for (let round = 0; round < 2; round += 1) {
    const step = searchStep / 2
    let roundBestExit: RecoveryExit = refinedExit
    let roundBestAngle = bestAngle
    for (let offset = -3; offset <= 3; offset += 1) {
      if (offset === 0) continue
      const angle = bestAngle + (offset * step) / 3
      const exit = evaluate(angle)
      if (exit && exit.distanceM < roundBestExit.distanceM) {
        roundBestExit = exit
        roundBestAngle = angle
      }
    }
    refinedExit = roundBestExit
    bestAngle = roundBestAngle
    searchStep /= 3
  }
  bestExit = refinedExit
  // Симметричный выход из узкой горловины в две стороны означает, что
  // сторона барьера не определена; такой возврат запрещаем.
  const ambiguityTolerance =
    bestExit.distanceM * RECOVERY_AMBIGUITY_RELATIVE + 1e-12
  for (const entry of initial) {
    if (entry.exit.distanceM > bestExit.distanceM + ambiguityTolerance) {
      continue
    }
    const delta = Math.abs(entry.angle - bestAngle)
    const normalized = Math.min(delta, Math.PI * 2 - delta)
    if (normalized > Math.PI / 3) return null
  }
  const opposite = evaluate(bestAngle + Math.PI)
  if (
    opposite &&
    opposite.distanceM <= bestExit.distanceM + ambiguityTolerance
  ) {
    return null
  }
  return bestExit
}

function findRecoveryAnchorCell(
  context: SampleContext,
  field: FlowField,
  position: Vec2,
  exitPoint: Vec2,
  agentRadiusM: number,
  components: Int32Array,
  requiredComponent: number,
): number {
  const { grid, geometry } = context
  const commonRadius = grid.radiusM
  const containing = scalarCellIndex(grid, exitPoint.x, exitPoint.y)
  if (containing < 0) return -1
  const baseRow = Math.floor(containing / grid.columns)
  const baseColumn = containing - baseRow * grid.columns
  const maxRing = 8
  const minRow = Math.max(0, baseRow - maxRing)
  const maxRow = Math.min(grid.rows - 1, baseRow + maxRing)
  const minColumn = Math.max(0, baseColumn - maxRing)
  const maxColumn = Math.min(grid.columns - 1, baseColumn + maxRing)
  const candidateIndices: { index: number; distance: number }[] = []
  for (let row = minRow; row <= maxRow; row += 1) {
    const centerY = cellCenterY(grid, row)
    for (let column = minColumn; column <= maxColumn; column += 1) {
      const index = row * grid.columns + column
      if (grid.weights[index]! <= 0) continue
      const centerX = cellCenterX(grid, column)
      const dx = centerX - exitPoint.x
      const dy = centerY - exitPoint.y
      candidateIndices.push({ index, distance: dx * dx + dy * dy })
    }
  }
  candidateIndices.sort((left, right) => left.distance - right.distance)
  const directions = field.directions
  if (!directions) return -1
  for (const candidate of candidateIndices) {
    if (components[candidate.index] !== requiredComponent) continue
    const center = cellCenter(grid, candidate.index)
    if (!geometry.isSegmentClear(exitPoint, center, commonRadius)) continue
    if (!geometry.isSegmentClear(position, center, agentRadiusM)) continue
    if (directions[candidate.index] === FLOW_DIRECTION_NONE) return -1
    return candidate.index
  }
  return -1
}

function findLocalRecoveryAnchor(
  context: SampleContext,
  field: FlowField,
  x: number,
  y: number,
  agentRadiusM: number,
): LocalRecoveryAnchor | null {
  if (field.status !== 'ready' || !field.directions) return null
  const { grid, geometry } = context
  const commonRadius = grid.radiusM
  if (agentRadiusM >= commonRadius) return null
  const position = { x, y }
  if (!geometry.pointAllowed(position, agentRadiusM)) return null
  const containing = scalarCellIndex(grid, x, y)
  if (containing < 0) return null
  const components = getGridComponents(grid)
  const directions = field.directions
  const localMaxDistance =
    commonRadius -
    agentRadiusM +
    grid.cellSizeM * Math.SQRT2 +
    GEOMETRY_EPSILON
  const visibilityRadius = Math.max(
    localMaxDistance,
    commonRadius + grid.cellSizeM * 2,
  )
  const maxRing = Math.min(
    8,
    Math.max(2, Math.ceil(visibilityRadius / grid.cellSizeM) + 1),
  )
  const baseRow = Math.floor(containing / grid.columns)
  const baseColumn = containing - baseRow * grid.columns
  const minRow = Math.max(0, baseRow - maxRing)
  const maxRow = Math.min(grid.rows - 1, baseRow + maxRing)
  const minColumn = Math.max(0, baseColumn - maxRing)
  const maxColumn = Math.min(grid.columns - 1, baseColumn + maxRing)
  let visibleComponent = -1
  let visibleReachable = false
  for (let row = minRow; row <= maxRow; row += 1) {
    const centerY = cellCenterY(grid, row)
    for (let column = minColumn; column <= maxColumn; column += 1) {
      const index = row * grid.columns + column
      if (grid.weights[index]! <= 0) continue
      const centerX = cellCenterX(grid, column)
      if (
        Math.hypot(centerX - x, centerY - y) > visibilityRadius + 1e-9
      ) {
        continue
      }
      if (
        !geometry.isSegmentClear(
          position,
          { x: centerX, y: centerY },
          agentRadiusM,
        )
      ) {
        continue
      }
      const component = components[index]!
      if (visibleComponent === -1) {
        visibleComponent = component
      } else if (component !== visibleComponent) {
        // Физически видимы ячейки разных компонент общего поля: локальный
        // возврат неоднозначен (горловина/проём), выбираем консервативный отказ.
        return null
      }
      if (directions[index] !== FLOW_DIRECTION_NONE) {
        visibleReachable = true
      }
    }
  }
  if (visibleComponent === -1 || !visibleReachable) return null
  const exit = findNearestCommonSafeExit(context, position, agentRadiusM)
  if (!exit || exit.distanceM <= 1e-12) return null
  const anchorCell = findRecoveryAnchorCell(
    context,
    field,
    position,
    exit.point,
    agentRadiusM,
    components,
    visibleComponent,
  )
  if (anchorCell < 0) return null
  const direction = directionToPoint(x, y, exit.point)
  if (direction.length === 0) return null
  return {
    anchorCell,
    directionX: direction.x,
    directionY: direction.y,
  }
}

interface WeightedNode {
  readonly column: number
  readonly row: number
  readonly index: number
  readonly weight: number
}

function dirtyInterpolationNodes(
  grid: NavigationGrid,
  x: number,
  y: number,
): WeightedNode[] {
  const ux = (x - grid.bounds.x) / grid.cellSizeM
  const uy = (y - grid.bounds.y) / grid.cellSizeM
  const gx = ux - 0.5
  const gy = uy - 0.5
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
  const result: WeightedNode[] = []
  const xCount = column0 === column1 ? 1 : 2
  const yCount = row0 === row1 ? 1 : 2
  for (let xi = 0; xi < xCount; xi += 1) {
    const column = xi === 0 ? column0 : column1
    const weightX = xCount === 1 ? 1 : xi === 0 ? 1 - tx : tx
    if (weightX <= 0) continue
    for (let yi = 0; yi < yCount; yi += 1) {
      const row = yi === 0 ? row0 : row1
      const weightY = yCount === 1 ? 1 : yi === 0 ? 1 - ty : ty
      const weight = weightX * weightY
      if (weight <= 0) continue
      result.push({
        column,
        row,
        index: row * grid.columns + column,
        weight,
      })
    }
  }
  return result
}

function sampleDirty(
  context: SampleContext,
  field: FlowField,
  x: number,
  y: number,
  agentRadiusM: number,
  output: NavigationDirectionBuffer,
  outputIndex: number,
  offset: number,
  cellIndices: Int32Array | undefined,
): NavigationSampleCode {
  const { grid, geometry } = context
  const radius = grid.radiusM
  const position = { x, y }
  writeZeroDirection(output, outputIndex)
  if (cellIndices) cellIndices[offset] = scalarCellIndex(grid, x, y)
  if (!geometry.pointAllowed(position, radius)) {
    const recovery = findLocalRecoveryAnchor(
      context,
      field,
      x,
      y,
      agentRadiusM,
    )
    if (recovery) {
      output[outputIndex] = recovery.directionX
      output[outputIndex + 1] = recovery.directionY
      return NAVIGATION_SAMPLE_OK
    }
    return NAVIGATION_SAMPLE_UNREACHABLE
  }

  const approach = field.approachPoint
  if (approach) {
    const direct = directionToPoint(x, y, approach)
    if (
      direct.length > 0 &&
      geometry.isSegmentClear(position, approach, radius)
    ) {
      output[outputIndex] = direct.x
      output[outputIndex + 1] = direct.y
      return NAVIGATION_SAMPLE_OK
    }
  }

  const directions = field.directions
  if (!directions) return NAVIGATION_SAMPLE_UNREACHABLE
  const nodes = dirtyInterpolationNodes(grid, x, y)
  let vectorX = 0
  let vectorY = 0
  let totalWeight = 0
  for (const node of nodes) {
    const code = directions[node.index]!
    if (code === FLOW_DIRECTION_NONE) continue
    const center = {
      x: cellCenterX(grid, node.column),
      y: cellCenterY(grid, node.row),
    }
    if (!geometry.isSegmentClear(position, center, radius)) continue
    let directionX: number
    let directionY: number
    if (code === FLOW_DIRECTION_GOAL) {
      if (!approach) continue
      const toApproach = directionToPoint(center.x, center.y, approach)
      if (toApproach.length === 0) continue
      directionX = toApproach.x
      directionY = toApproach.y
    } else {
      const direction = code - 1
      if (direction < 0 || direction >= DIRECTION_COUNT) continue
      directionX = DIRECTION_VECTOR_X[direction]!
      directionY = DIRECTION_VECTOR_Y[direction]!
    }
    vectorX += directionX * node.weight
    vectorY += directionY * node.weight
    totalWeight += node.weight
  }
  if (totalWeight > 0) {
    const length = Math.sqrt(vectorX * vectorX + vectorY * vectorY)
    if (length > 1e-12) {
      const directionX = vectorX / length
      const directionY = vectorY / length
      if (isProbeSafe(context, x, y, directionX, directionY, radius)) {
        output[outputIndex] = directionX
        output[outputIndex + 1] = directionY
        return NAVIGATION_SAMPLE_OK
      }
    }
  }

  const anchor = findAnchorCell(
    grid,
    geometry,
    position,
    radius,
    (index) => directions[index] !== FLOW_DIRECTION_NONE,
  )
  if (anchor >= 0) {
    const center = cellCenter(grid, anchor)
    const code = directions[anchor]!
    if (code === FLOW_DIRECTION_GOAL) {
      if (approach) {
        const toApproach = directionToPoint(x, y, approach)
        if (
          toApproach.length > 0 &&
          isProbeSafe(
            context,
            x,
            y,
            toApproach.x,
            toApproach.y,
            radius,
            Math.min(grid.cellSizeM * SAMPLE_PROBE_FACTOR, toApproach.length),
          )
        ) {
          output[outputIndex] = toApproach.x
          output[outputIndex + 1] = toApproach.y
          return NAVIGATION_SAMPLE_OK
        }
      }
    } else if (code >= 1 && code <= DIRECTION_COUNT) {
      const directionX = DIRECTION_VECTOR_X[code - 1]!
      const directionY = DIRECTION_VECTOR_Y[code - 1]!
      if (isProbeSafe(context, x, y, directionX, directionY, radius)) {
        output[outputIndex] = directionX
        output[outputIndex + 1] = directionY
        return NAVIGATION_SAMPLE_OK
      }
    }
    const toCenter = directionToPoint(x, y, center)
    if (toCenter.length > 0) {
      output[outputIndex] = toCenter.x
      output[outputIndex + 1] = toCenter.y
      return NAVIGATION_SAMPLE_OK
    }
  }

  // Последний локальный резерв: любое направление видимой соседней ячейки,
  // безопасное на пробном отрезке.
  for (const node of nodes) {
    const code = directions[node.index]!
    if (code === FLOW_DIRECTION_NONE || code === FLOW_DIRECTION_GOAL) continue
    const direction = code - 1
    if (direction < 0 || direction >= DIRECTION_COUNT) continue
    const directionX = DIRECTION_VECTOR_X[direction]!
    const directionY = DIRECTION_VECTOR_Y[direction]!
    if (isProbeSafe(context, x, y, directionX, directionY, radius)) {
      output[outputIndex] = directionX
      output[outputIndex + 1] = directionY
      return NAVIGATION_SAMPLE_OK
    }
  }
  return NAVIGATION_SAMPLE_UNREACHABLE
}

function supportedQueryCoordinates(x: number, y: number): boolean {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Math.abs(x) <= MAX_SUPPORTED_COORDINATE &&
    Math.abs(y) <= MAX_SUPPORTED_COORDINATE
  )
}

function sampleCore(
  context: SampleContext,
  field: FlowField,
  x: number,
  y: number,
  agentRadiusM: number,
  output: NavigationDirectionBuffer,
  outputIndex: number,
  offset: number,
  cellIndices: Int32Array | undefined,
): NavigationSampleCode {
  writeZeroDirection(output, outputIndex)
  const { grid, geometry } = context
  const radius = grid.radiusM
  if (!supportedQueryCoordinates(x, y)) {
    if (cellIndices) cellIndices[offset] = -1
    return NAVIGATION_SAMPLE_UNREACHABLE
  }
  const position = { x, y }
  if (!insideBoundsForRadius(grid, x, y, agentRadiusM)) {
    if (cellIndices) cellIndices[offset] = -1
    return NAVIGATION_SAMPLE_UNREACHABLE
  }
  const goalX = field.goalPosition.x
  const goalY = field.goalPosition.y
  const deltaGoalX = goalX - x
  const deltaGoalY = goalY - y
  const captureRadius = agentRadiusM + 1e-9
  const isAtGoal =
    deltaGoalX * deltaGoalX + deltaGoalY * deltaGoalY <=
    captureRadius * captureRadius
  const insideCommonBounds = insideBoundsForRadius(grid, x, y, radius)

  if (!insideCommonBounds) {
    if (!geometry.pointAllowed(position, agentRadiusM)) {
      if (cellIndices) cellIndices[offset] = -1
      return NAVIGATION_SAMPLE_UNREACHABLE
    }
    if (cellIndices) cellIndices[offset] = scalarCellIndex(grid, x, y)
    if (isAtGoal) return NAVIGATION_SAMPLE_AT_GOAL
    if (field.status !== 'ready' || !field.directions) {
      return NAVIGATION_SAMPLE_UNREACHABLE
    }
    if (agentRadiusM + 1e-9 < field.approachDistanceM) {
      return NAVIGATION_SAMPLE_AGENT_TOO_SMALL
    }
    const recovery = findLocalRecoveryAnchor(
      context,
      field,
      x,
      y,
      agentRadiusM,
    )
    if (recovery) {
      output[outputIndex] = recovery.directionX
      output[outputIndex + 1] = recovery.directionY
      return NAVIGATION_SAMPLE_OK
    }
    return NAVIGATION_SAMPLE_UNREACHABLE
  }

  if (field.status !== 'ready' || !field.directions) {
    if (!geometry.pointAllowed(position, agentRadiusM)) {
      if (cellIndices) cellIndices[offset] = scalarCellIndex(grid, x, y)
      return NAVIGATION_SAMPLE_UNREACHABLE
    }
    if (cellIndices) cellIndices[offset] = scalarCellIndex(grid, x, y)
    if (isAtGoal) return NAVIGATION_SAMPLE_AT_GOAL
    return sampleFieldUnavailable(
      context,
      field,
      x,
      y,
      agentRadiusM,
      output,
      outputIndex,
      offset,
      cellIndices,
    )
  }

  const cellSize = grid.cellSizeM
  const left = grid.bounds.x
  const bottom = grid.bounds.y
  const ux = (x - left) / cellSize
  const uy = (y - bottom) / cellSize
  const baseColumn = Math.min(
    Math.max(Math.floor(ux), 0),
    grid.columns - 1,
  )
  const baseRow = Math.min(Math.max(Math.floor(uy), 0), grid.rows - 1)
  const baseIndex = baseRow * grid.columns + baseColumn
  if (cellIndices) cellIndices[offset] = baseIndex

  const gx = ux - 0.5
  const gy = uy - 0.5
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

  const index00 = row0 * grid.columns + column0
  const index10 = row0 * grid.columns + column1
  const index01 = row1 * grid.columns + column0
  const index11 = row1 * grid.columns + column1
  const nearWall = grid.nearWall
  const dirty =
    nearWall[baseIndex] === 1 ||
    nearWall[index00] === 1 ||
    nearWall[index10] === 1 ||
    nearWall[index01] === 1 ||
    nearWall[index11] === 1

  if (dirty || agentRadiusM > radius + GEOMETRY_EPSILON) {
    if (!geometry.pointAllowed(position, agentRadiusM)) {
      return NAVIGATION_SAMPLE_UNREACHABLE
    }
    if (isAtGoal) return NAVIGATION_SAMPLE_AT_GOAL
    if (agentRadiusM + 1e-9 < field.approachDistanceM) {
      return NAVIGATION_SAMPLE_AGENT_TOO_SMALL
    }
    if (dirty) {
      return sampleDirty(
        context,
        field,
        x,
        y,
        agentRadiusM,
        output,
        outputIndex,
        offset,
        cellIndices,
      )
    }
  } else {
    if (isAtGoal) return NAVIGATION_SAMPLE_AT_GOAL
    if (agentRadiusM + 1e-9 < field.approachDistanceM) {
      return NAVIGATION_SAMPLE_AGENT_TOO_SMALL
    }
  }

  if (geometry.segmentCount === 0 && field.approachPoint) {
    const direct = directionToPoint(x, y, field.approachPoint)
    if (direct.length > 0) {
      output[outputIndex] = direct.x
      output[outputIndex + 1] = direct.y
      return NAVIGATION_SAMPLE_OK
    }
  }

  const directions = field.directions
  const approach = field.approachPoint
  let vectorX = 0
  let vectorY = 0
  let hasDirection = false
  let bestWeight = -1
  let bestX = 0
  let bestY = 0
  const xCount = column0 === column1 ? 1 : 2
  const yCount = row0 === row1 ? 1 : 2
  for (let xi = 0; xi < xCount; xi += 1) {
    const column = xi === 0 ? column0 : column1
    const weightX = xCount === 1 ? 1 : xi === 0 ? 1 - tx : tx
    if (weightX <= 0) continue
    for (let yi = 0; yi < yCount; yi += 1) {
      const row = yi === 0 ? row0 : row1
      const weightY = yCount === 1 ? 1 : yi === 0 ? 1 - ty : ty
      const weight = weightX * weightY
      if (weight <= 0) continue
      const index = row * grid.columns + column
      const code = directions[index]!
      if (code === FLOW_DIRECTION_NONE) continue
      let directionX: number
      let directionY: number
      if (code === FLOW_DIRECTION_GOAL) {
        if (!approach) continue
        const centerX = left + (column + 0.5) * cellSize
        const centerY = bottom + (row + 0.5) * cellSize
        const toApproach = directionToPoint(centerX, centerY, approach)
        if (toApproach.length > 0) {
          directionX = toApproach.x
          directionY = toApproach.y
        } else {
          const fromPosition = directionToPoint(x, y, approach)
          if (fromPosition.length === 0) continue
          directionX = fromPosition.x
          directionY = fromPosition.y
        }
      } else {
        const direction = code - 1
        if (direction < 0 || direction >= DIRECTION_COUNT) continue
        directionX = DIRECTION_VECTOR_X[direction]!
        directionY = DIRECTION_VECTOR_Y[direction]!
      }
      vectorX += directionX * weight
      vectorY += directionY * weight
      hasDirection = true
      if (weight > bestWeight) {
        bestWeight = weight
        bestX = directionX
        bestY = directionY
      }
    }
  }
  if (hasDirection) {
    const length = Math.sqrt(vectorX * vectorX + vectorY * vectorY)
    if (length > 1e-12) {
      output[outputIndex] = vectorX / length
      output[outputIndex + 1] = vectorY / length
      return NAVIGATION_SAMPLE_OK
    }
    if (bestWeight >= 0) {
      output[outputIndex] = bestX
      output[outputIndex + 1] = bestY
      return NAVIGATION_SAMPLE_OK
    }
  }
  return sampleDirty(
    context,
    field,
    x,
    y,
    agentRadiusM,
    output,
    outputIndex,
    offset,
    cellIndices,
  )
}

class NavigationGoalHandleImpl implements NavigationGoalHandle {
  private readonly context: SampleContext
  readonly goalPointId: string
  readonly field: FlowField
  readonly approachPoint: Vec2 | null
  readonly approachDistanceM: number

  constructor(context: SampleContext, field: FlowField) {
    this.context = context
    this.field = field
    this.goalPointId = field.goalPointId
    this.approachPoint = field.approachPoint
    this.approachDistanceM = field.approachDistanceM
  }

  sampleDirectionInto(
    positionX: number,
    positionY: number,
    agentRadiusM: number,
    directions: NavigationDirectionBuffer,
    offset = 0,
    cellIndices?: Int32Array,
  ): NavigationSampleCode {
    validateAgentRadius(agentRadiusM)
    const outputIndex = prepareOutputOffset(directions, offset, cellIndices)
    return sampleCore(
      this.context,
      this.field,
      positionX,
      positionY,
      agentRadiusM,
      directions,
      outputIndex,
      offset,
      cellIndices,
    )
  }
}

function sampleUnreachableReason(
  context: SampleContext,
  field: FlowField,
  position: Vec2,
  agentRadiusM: number,
): NavigationQueryReason {
  if (field.status !== 'ready' || !field.directions) {
    return field.unreachableReason ?? 'route_not_found'
  }
  if (
    !isSupportedPoint(position) ||
    !context.geometry.pointAllowed(position, agentRadiusM)
  ) {
    return 'position_blocked'
  }
  if (
    !insideBoundsForRadius(
      context.grid,
      position.x,
      position.y,
      context.grid.radiusM,
    ) ||
    !context.geometry.pointAllowed(position, context.grid.radiusM)
  ) {
    return 'no_local_anchor'
  }
  return 'route_not_found'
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

function traceCellPath(
  system: NavigationSystemImpl,
  field: FlowField,
  startAnchor: number,
  startPosition: Vec2,
  targetPosition: Vec2,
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
      if (distanceSquared(last, targetPosition) > 1e-18) {
        points.push(clonePoint(targetPosition))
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
    if (last.x !== centerX || last.y !== centerY) {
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
    for (
      let candidate = points.length - 1;
      candidate > index + 1;
      candidate -= 1
    ) {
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
  private readonly context: SampleContext
  private readonly handles: Map<string, NavigationGoalHandleImpl>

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
    this.context = { grid, geometry }
    this.handles = new Map()
    for (const [id, field] of fields) {
      this.handles.set(id, new NavigationGoalHandleImpl(this.context, field))
    }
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

  getGoalHandle(goalPointId: string): NavigationGoalHandle {
    const handle = this.handles.get(goalPointId)
    if (!handle) {
      throw new RangeError(
        `Поле для точки-цели «${goalPointId}» не подготовлено`,
      )
    }
    return handle
  }

  sampleDirectionInto(
    goalPointId: string,
    positionX: number,
    positionY: number,
    agentRadiusM: number,
    directions: NavigationDirectionBuffer,
    offset = 0,
    cellIndices?: Int32Array,
  ): NavigationSampleCode {
    const handle = this.handles.get(goalPointId)
    if (!handle) {
      throw new RangeError(
        `Поле для точки-цели «${goalPointId}» не подготовлено`,
      )
    }
    return handle.sampleDirectionInto(
      positionX,
      positionY,
      agentRadiusM,
      directions,
      offset,
      cellIndices,
    )
  }

  sampleDirection(
    goalPointId: string,
    position: Vec2,
    agentRadiusM = this.maxRadiusM,
  ): NavigationDirectionSample {
    validateAgentRadius(agentRadiusM)
    const handle = this.handles.get(goalPointId)
    if (!handle) {
      throw new RangeError(
        `Поле для точки-цели «${goalPointId}» не подготовлено`,
      )
    }
    if (!isSupportedPoint(position)) {
      return {
        status: 'unreachable',
        direction: { x: 0, y: 0 },
        cellIndex: -1,
        atGoal: false,
        reason: 'position_blocked',
      }
    }
    const code = handle.sampleDirectionInto(
      position.x,
      position.y,
      agentRadiusM,
      SCRATCH_DIRECTIONS,
      0,
      SCRATCH_CELL,
    )
    if (code === NAVIGATION_SAMPLE_OK) {
      return {
        status: 'ok',
        direction: { x: SCRATCH_DIRECTIONS[0]!, y: SCRATCH_DIRECTIONS[1]! },
        cellIndex: SCRATCH_CELL[0]!,
        atGoal: false,
        reason: null,
      }
    }
    if (code === NAVIGATION_SAMPLE_AT_GOAL) {
      return {
        status: 'ok',
        direction: { x: 0, y: 0 },
        cellIndex: SCRATCH_CELL[0]!,
        atGoal: true,
        reason: null,
      }
    }
    if (code === NAVIGATION_SAMPLE_AGENT_TOO_SMALL) {
      return {
        status: 'unreachable',
        direction: { x: 0, y: 0 },
        cellIndex: SCRATCH_CELL[0]!,
        atGoal: false,
        reason: 'agent_too_small_for_common_approach',
      }
    }
    return {
      status: 'unreachable',
      direction: { x: 0, y: 0 },
      cellIndex: SCRATCH_CELL[0]!,
      atGoal: false,
      reason: sampleUnreachableReason(
        this.context,
        handle.field,
        position,
        agentRadiusM,
      ),
    }
  }

  getRoute(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM = this.maxRadiusM,
  ): NavigationRoute {
    validateAgentRadius(agentRadiusM)
    const handle = this.handles.get(goalPointId)
    if (!handle) {
      throw new RangeError(
        `Поле для точки-цели «${goalPointId}» не подготовлено`,
      )
    }
    const field = handle.field
    const unreachable = (reason: NavigationQueryReason): NavigationRoute => {
      this._unreachableQueryCount += 1
      return {
        goalPointId,
        status: 'unreachable',
        points: [],
        lengthM: 0,
        direct: false,
        reason,
      }
    }
    if (!isSupportedPoint(startPosition)) {
      return unreachable('position_blocked')
    }
    const radius = this.grid.radiusM
    const captureRadius = agentRadiusM + 1e-9
    if (
      distanceSquared(startPosition, field.goalPosition) <=
        captureRadius * captureRadius &&
      this.geometry.pointAllowed(startPosition, agentRadiusM)
    ) {
      return {
        goalPointId,
        status: 'ok',
        points: [clonePoint(startPosition)],
        lengthM: 0,
        direct: true,
        reason: null,
      }
    }

    let target: Vec2 | null = null
    if (field.status === 'ready' && field.approachPoint) {
      if (agentRadiusM + 1e-9 < field.approachDistanceM) {
        return unreachable('agent_too_small_for_common_approach')
      }
      target = field.approachPoint
    } else if (
      field.unreachableReason === 'no_anchor_cell' &&
      field.approachPoint
    ) {
      if (agentRadiusM + 1e-9 < field.approachDistanceM) {
        return unreachable('agent_too_small_for_common_approach')
      }
      target = field.approachPoint
    } else {
      return unreachable(field.unreachableReason ?? 'route_not_found')
    }

    const commonStartAllowed = this.geometry.pointAllowed(
      startPosition,
      radius,
    )
    let startAnchor = -1
    if (!commonStartAllowed) {
      if (!this.geometry.pointAllowed(startPosition, agentRadiusM)) {
        return unreachable('position_blocked')
      }
      if (field.status !== 'ready' || !field.directions) {
        return unreachable(field.unreachableReason ?? 'position_blocked')
      }
      const recovery = findLocalRecoveryAnchor(
        this.context,
        field,
        startPosition.x,
        startPosition.y,
        agentRadiusM,
      )
      if (!recovery) return unreachable('no_local_anchor')
      startAnchor = recovery.anchorCell
    } else {
      const targetDistance = Math.hypot(
        target.x - startPosition.x,
        target.y - startPosition.y,
      )
      if (targetDistance <= 1e-9) {
        return {
          goalPointId,
          status: 'ok',
          points: [clonePoint(startPosition)],
          lengthM: 0,
          direct: true,
          reason: null,
        }
      }
      if (this.geometry.isSegmentClear(startPosition, target, radius)) {
        const points = [clonePoint(startPosition), clonePoint(target)]
        return {
          goalPointId,
          status: 'ok',
          points,
          lengthM: targetDistance,
          direct: true,
          reason: null,
        }
      }
      if (field.status !== 'ready' || !field.directions) {
        return unreachable(field.unreachableReason ?? 'route_not_found')
      }
      const directions = field.directions
      startAnchor = findAnchorCell(
        this.grid,
        this.geometry,
        startPosition,
        radius,
        (index) => directions[index] !== FLOW_DIRECTION_NONE,
      )
      if (startAnchor < 0) return unreachable('route_not_found')
    }
    const cellPath = traceCellPath(
      this,
      field,
      startAnchor,
      startPosition,
      target,
    )
    if (!cellPath) return unreachable('route_not_found')
    const simplified = simplifyRoute(this, cellPath)
    const lengthM = routeLength(simplified)
    if (!Number.isFinite(lengthM) || simplified.length === 0) {
      return unreachable('route_not_found')
    }
    return {
      goalPointId,
      status: 'ok',
      points: simplified,
      lengthM,
      direct: false,
      reason: null,
    }
  }

  getRouteLength(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM = this.maxRadiusM,
  ): number | null {
    const route = this.getRoute(goalPointId, startPosition, agentRadiusM)
    return route.status === 'ok' ? route.lengthM : null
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
