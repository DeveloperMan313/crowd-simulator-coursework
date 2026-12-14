import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import {
  GEOMETRY_EPSILON,
  checkPath,
  checkPosition,
  distancePointToSegment,
  getNormalizedPolygonSegments,
  isSupportedNumber,
  isSupportedPoint,
  type GeometrySegment,
} from '@/engine/geometry'
import { DEFAULT_SPATIAL_CELL_SIZE_M, SpatialHashGrid } from '@/engine/spatial'

export interface ExitPlacementSnapshot {
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly radiusM: ArrayLike<number>
}

export interface ExitPlacementOptions {
  /** Шаг колец поиска безопасной позиции у двери, м. */
  readonly stepM?: number
  /** Максимальный радиус поиска безопасной позиции, м. */
  readonly maxSearchRadiusM?: number
  /** Число направлений на каждом кольце. */
  readonly directionsPerRing?: number
  /** Размер ячейки пространственного индекса для проверки соседей, м. */
  readonly spatialCellSizeM?: number
}

interface NormalizedExitPlacementOptions {
  readonly stepM: number
  readonly maxSearchRadiusM: number
  readonly directionsPerRing: number
  readonly spatialCellSizeM: number
}

export const DEFAULT_EXIT_SEARCH_STEP_M = 0.25
export const DEFAULT_EXIT_SEARCH_MAX_RADIUS_M = 5
export const DEFAULT_EXIT_SEARCH_DIRECTIONS = 16

const FULL_TURN = Math.PI * 2
const ANGLE_EPSILON = 1e-12
const RADIUS_EPSILON = 1e-12
const START_RING_FRACTIONS = [1, 0.875, 0.75, 0.625, 0.5, 0.375, 0.25, 0.125] as const
const MAX_RADIAL_REFINEMENT_PROBES = 128

function normalizeOptions(
  options: ExitPlacementOptions = {},
): NormalizedExitPlacementOptions {
  const stepM = options.stepM ?? DEFAULT_EXIT_SEARCH_STEP_M
  if (!isSupportedNumber(stepM) || stepM <= 0) {
    throw new RangeError('Шаг поиска выхода должен быть положительным конечным числом')
  }
  const maxSearchRadiusM =
    options.maxSearchRadiusM ?? DEFAULT_EXIT_SEARCH_MAX_RADIUS_M
  if (!isSupportedNumber(maxSearchRadiusM) || maxSearchRadiusM < 0) {
    throw new RangeError(
      'Максимальный радиус поиска выхода должен быть неотрицательным конечным числом',
    )
  }
  const directionsPerRing =
    options.directionsPerRing ?? DEFAULT_EXIT_SEARCH_DIRECTIONS
  if (
    !Number.isSafeInteger(directionsPerRing) ||
    directionsPerRing < 1 ||
    directionsPerRing > 4096
  ) {
    throw new RangeError(
      'Число направлений поиска выхода должно быть целым числом от 1 до 4096',
    )
  }
  const spatialCellSizeM =
    options.spatialCellSizeM ?? DEFAULT_SPATIAL_CELL_SIZE_M
  if (!isSupportedNumber(spatialCellSizeM) || spatialCellSizeM <= 0) {
    throw new RangeError(
      'Размер ячейки пространственного индекса должен быть положительным конечным числом',
    )
  }
  return { stepM, maxSearchRadiusM, directionsPerRing, spatialCellSizeM }
}

interface PlacedAgent {
  readonly x: number
  readonly y: number
  readonly radiusM: number
}

function pointsWithinEpsilon(first: Vec2, second: Vec2): boolean {
  const dx = first.x - second.x
  const dy = first.y - second.y
  return dx * dx + dy * dy <= GEOMETRY_EPSILON * GEOMETRY_EPSILON
}

function simplifyOpenVertices(vertices: readonly Vec2[]): Vec2[] {
  const result: Vec2[] = []
  for (const vertex of vertices) {
    const last = result[result.length - 1]
    if (last && pointsWithinEpsilon(last, vertex)) continue
    while (result.length >= 2) {
      const previous = result[result.length - 2]!
      const current = result[result.length - 1]!
      if (distancePointToSegment(current, previous, vertex) <= GEOMETRY_EPSILON) {
        result.pop()
      } else {
        break
      }
    }
    result.push({ x: vertex.x, y: vertex.y })
  }
  return result
}

function simplifyClosedVertices(vertices: readonly Vec2[]): Vec2[] {
  const unique: Vec2[] = []
  for (const vertex of vertices) {
    const last = unique[unique.length - 1]
    if (last && pointsWithinEpsilon(last, vertex)) continue
    unique.push({ x: vertex.x, y: vertex.y })
  }
  if (unique.length > 1 && pointsWithinEpsilon(unique[0]!, unique[unique.length - 1]!)) {
    unique.pop()
  }
  let changed = true
  while (changed && unique.length > 3) {
    changed = false
    const count = unique.length
    for (let index = 0; index < count; index += 1) {
      const previous = unique[(index - 1 + count) % count]!
      const current = unique[index]!
      const next = unique[(index + 1) % count]!
      if (distancePointToSegment(current, previous, next) <= GEOMETRY_EPSILON) {
        unique.splice(index, 1)
        changed = true
        break
      }
    }
  }
  return unique
}

function pointToInfiniteLineDistance(
  point: Vec2,
  start: Vec2,
  end: Vec2,
): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = Math.hypot(dx, dy)
  if (!(length > 0) || !Number.isFinite(length)) {
    return Math.hypot(point.x - start.x, point.y - start.y)
  }
  const cross = (point.x - start.x) * dy - (point.y - start.y) * dx
  return Math.abs(cross) / length
}

function mergeCollinearTouching(
  first: GeometrySegment,
  second: GeometrySegment,
): GeometrySegment | null {
  const dx = first.end.x - first.start.x
  const dy = first.end.y - first.start.y
  const length = Math.hypot(dx, dy)
  if (!(length > GEOMETRY_EPSILON) || !Number.isFinite(length)) return null
  if (
    pointToInfiniteLineDistance(second.start, first.start, first.end) >
      GEOMETRY_EPSILON ||
    pointToInfiniteLineDistance(second.end, first.start, first.end) >
      GEOMETRY_EPSILON
  ) {
    return null
  }
  const ux = dx / length
  const uy = dy / length
  const project = (point: Vec2): number =>
    (point.x - first.start.x) * ux + (point.y - first.start.y) * uy
  const secondStart = project(second.start)
  const secondEnd = project(second.end)
  const secondLow = Math.min(secondStart, secondEnd)
  const secondHigh = Math.max(secondStart, secondEnd)
  if (
    secondHigh < -GEOMETRY_EPSILON ||
    secondLow > length + GEOMETRY_EPSILON
  ) {
    return null
  }
  let minPoint = first.start
  let maxPoint = first.end
  let minProjection = 0
  let maxProjection = length
  for (const point of [second.start, second.end]) {
    const projection = project(point)
    if (projection < minProjection) {
      minProjection = projection
      minPoint = point
    }
    if (projection > maxProjection) {
      maxProjection = projection
      maxPoint = point
    }
  }
  return {
    start: { x: minPoint.x, y: minPoint.y },
    end: { x: maxPoint.x, y: maxPoint.y },
  }
}

function mergeCollinearSegments(segments: readonly GeometrySegment[]): GeometrySegment[] {
  const merged: GeometrySegment[] = []
  for (const segment of segments) {
    const dx = segment.end.x - segment.start.x
    const dy = segment.end.y - segment.start.y
    if (!(Math.hypot(dx, dy) > GEOMETRY_EPSILON)) continue
    merged.push({
      start: { x: segment.start.x, y: segment.start.y },
      end: { x: segment.end.x, y: segment.end.y },
    })
  }
  let changed = true
  while (changed) {
    changed = false
    outer: for (let firstIndex = 0; firstIndex < merged.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < merged.length; secondIndex += 1) {
        const combined = mergeCollinearTouching(
          merged[firstIndex]!,
          merged[secondIndex]!,
        )
        if (!combined) continue
        merged[firstIndex] = combined
        merged.splice(secondIndex, 1)
        changed = true
        break outer
      }
    }
  }
  return merged
}

function collectObstacleSegments(map: MapEntity): GeometrySegment[] {
  const segments: GeometrySegment[] = []
  for (const obstacle of map.obstacles) {
    if (!obstacle.vertices.every(isSupportedPoint)) continue
    if (obstacle.closed) {
      if (obstacle.vertices.length < 3) continue
      const simplified = simplifyClosedVertices(obstacle.vertices)
      if (simplified.length < 3) continue
      for (const segment of getNormalizedPolygonSegments(simplified)) {
        segments.push({
          start: { x: segment.start.x, y: segment.start.y },
          end: { x: segment.end.x, y: segment.end.y },
        })
      }
    } else {
      const simplified = simplifyOpenVertices(obstacle.vertices)
      for (let index = 0; index < simplified.length - 1; index += 1) {
        const start = simplified[index]!
        const end = simplified[index + 1]!
        segments.push({
          start: { x: start.x, y: start.y },
          end: { x: end.x, y: end.y },
        })
      }
    }
  }
  return mergeCollinearSegments(segments)
}

function pushNormalizedAngle(angles: number[], angle: number): void {
  if (!Number.isFinite(angle)) return
  let normalized = angle % FULL_TURN
  if (normalized < 0) normalized += FULL_TURN
  if (normalized >= FULL_TURN) normalized -= FULL_TURN
  angles.push(normalized)
}

function addCircleBoundaryAngles(
  centerX: number,
  centerY: number,
  ringRadius: number,
  obstacleX: number,
  obstacleY: number,
  obstacleRadius: number,
  angles: number[],
): void {
  if (!(ringRadius > 0) || !(obstacleRadius > 0)) return
  const dx = obstacleX - centerX
  const dy = obstacleY - centerY
  const distance = Math.hypot(dx, dy)
  if (!Number.isFinite(distance) || distance <= 0) return
  const cosine =
    (distance * distance + ringRadius * ringRadius - obstacleRadius * obstacleRadius) /
    (2 * ringRadius * distance)
  if (!Number.isFinite(cosine)) return
  if (cosine < -1 - ANGLE_EPSILON || cosine > 1 + ANGLE_EPSILON) return
  const clamped = Math.max(-1, Math.min(1, cosine))
  const base = Math.atan2(dy, dx)
  const delta = Math.acos(clamped)
  pushNormalizedAngle(angles, base + delta)
  pushNormalizedAngle(angles, base - delta)
}

function addLineBoundaryAngles(
  ringRadius: number,
  normalX: number,
  normalY: number,
  value: number,
  angles: number[],
): void {
  if (!(ringRadius > 0) || !Number.isFinite(value)) return
  if (value < -1 - ANGLE_EPSILON || value > 1 + ANGLE_EPSILON) return
  const clamped = Math.max(-1, Math.min(1, value))
  const base = Math.atan2(normalY, normalX)
  const delta = Math.acos(clamped)
  pushNormalizedAngle(angles, base + delta)
  pushNormalizedAngle(angles, base - delta)
}

function addBoundsBoundaryAngles(
  centerX: number,
  centerY: number,
  ringRadius: number,
  blockRadius: number,
  map: MapEntity,
  angles: number[],
): void {
  if (!(ringRadius > 0)) return
  const { bounds } = map
  const left = bounds.x + blockRadius
  const right = bounds.x + bounds.width - blockRadius
  const bottom = bounds.y + blockRadius
  const top = bounds.y + bounds.height - blockRadius
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom) ||
    !Number.isFinite(top)
  ) {
    return
  }
  addLineBoundaryAngles(
    ringRadius,
    1,
    0,
    (left - centerX) / ringRadius,
    angles,
  )
  addLineBoundaryAngles(
    ringRadius,
    1,
    0,
    (right - centerX) / ringRadius,
    angles,
  )
  addLineBoundaryAngles(
    ringRadius,
    0,
    1,
    (bottom - centerY) / ringRadius,
    angles,
  )
  addLineBoundaryAngles(
    ringRadius,
    0,
    1,
    (top - centerY) / ringRadius,
    angles,
  )
}

function addSegmentBoundaryAngles(
  centerX: number,
  centerY: number,
  ringRadius: number,
  blockRadius: number,
  segment: GeometrySegment,
  angles: number[],
): void {
  const { start, end } = segment
  addCircleBoundaryAngles(
    centerX,
    centerY,
    ringRadius,
    start.x,
    start.y,
    blockRadius,
    angles,
  )
  addCircleBoundaryAngles(
    centerX,
    centerY,
    ringRadius,
    end.x,
    end.y,
    blockRadius,
    angles,
  )
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = Math.hypot(dx, dy)
  if (!(length > 0) || !Number.isFinite(length)) return
  const normalX = -dy / length
  const normalY = dx / length
  const offset = normalX * (centerX - start.x) + normalY * (centerY - start.y)
  for (const sign of [-1, 1]) {
    addLineBoundaryAngles(
      ringRadius,
      normalX,
      normalY,
      (sign * blockRadius - offset) / ringRadius,
      angles,
    )
  }
}

function sortAndDedupeAngles(angles: number[]): number {
  angles.sort((left, right) => left - right)
  let uniqueCount = 0
  for (let index = 0; index < angles.length; index += 1) {
    const angle = angles[index]!
    if (
      uniqueCount === 0 ||
      angle - angles[uniqueCount - 1]! > ANGLE_EPSILON
    ) {
      angles[uniqueCount] = angle
      uniqueCount += 1
    }
  }
  return uniqueCount
}

function sortAndDedupeRadii(radii: number[]): number {
  radii.sort((left, right) => left - right)
  let uniqueCount = 0
  for (let index = 0; index < radii.length; index += 1) {
    const radius = radii[index]!
    if (
      uniqueCount === 0 ||
      radius - radii[uniqueCount - 1]! > RADIUS_EPSILON
    ) {
      radii[uniqueCount] = radius
      uniqueCount += 1
    }
  }
  return uniqueCount
}

/**
 * Рабочее пространство одного шага обслуживания помещений.
 *
 * Пространственный индекс строится лениво один раз по снимку активных
 * агентов до первого выхода. Агенты, вошедшие в помещения в этом же шаге,
 * помечаются удалёнными, а выведенные агенты добавляются в наложение и
 * учитываются как соседи для последующих выходов без перестроения индекса.
 * Поиск кандидатов, проверки стен и соседей детерминированы.
 */
export class ExitPlacementWorkspace {
  private readonly map: MapEntity
  private readonly options: NormalizedExitPlacementOptions
  private readonly snapshot: ExitPlacementSnapshot
  private readonly count: number
  private readonly initialActiveMask: Uint8Array
  private readonly removed = new Set<number>()
  private readonly placed = new Map<number, PlacedAgent>()
  private readonly candidatePoint: Vec2 = { x: 0, y: 0 }
  private readonly doorPoint: Vec2 = { x: 0, y: 0 }
  private readonly obstacleSegments: readonly GeometrySegment[]
  private readonly directionsX: Float64Array
  private readonly directionsY: Float64Array
  private grid: SpatialHashGrid | null = null
  private maxNeighborRadiusM = 0

  constructor(
    map: MapEntity,
    snapshot: ExitPlacementSnapshot,
    activeMask: ArrayLike<boolean | number> | null | undefined,
    options: ExitPlacementOptions = {},
  ) {
    this.map = map
    this.options = normalizeOptions(options)
    this.snapshot = snapshot
    this.obstacleSegments = collectObstacleSegments(map)
    const count = snapshot.radiusM.length
    if (snapshot.x.length !== count || snapshot.y.length !== count) {
      throw new RangeError('Массивы снимка позиций и радиусов должны иметь одинаковую длину')
    }
    if (activeMask && activeMask.length < count) {
      throw new RangeError('Маска активности короче массива радиусов')
    }
    this.count = count
    this.initialActiveMask = new Uint8Array(count)
    for (let index = 0; index < count; index += 1) {
      this.initialActiveMask[index] = activeMask && !activeMask[index] ? 0 : 1
      const radius = snapshot.radiusM[index]
      if (
        radius === undefined ||
        !isSupportedNumber(radius) ||
        radius < 0
      ) {
        throw new RangeError(`Радиус агента ${index} должен быть неотрицательным конечным числом`)
      }
    }
    const directions = this.options.directionsPerRing
    this.directionsX = new Float64Array(directions)
    this.directionsY = new Float64Array(directions)
    for (let index = 0; index < directions; index += 1) {
      const angle = (2 * Math.PI * index) / directions
      this.directionsX[index] = Math.cos(angle)
      this.directionsY[index] = Math.sin(angle)
    }
  }

  /** Исключает агента из проверок соседей (например, после входа в помещение). */
  markRemoved(agentIndex: number): void {
    this.removed.add(agentIndex)
    this.placed.delete(agentIndex)
  }

  /**
   * Ищет ближайшую допустимую позицию для выхода агента у точки двери.
   * Кандидат обязан пропускать диск агента по геометрии карты и не
   * пересекаться с активными соседями и уже выведенными агентами. Кроме
   * локальной допустимости конечной точки проверяется непрерывная
   * проходимость диска от допустимого положения у двери, внутри круга
   * которого находится точка двери.
   */
  findSafePosition(
    agentIndex: number,
    doorPosition: Vec2,
    agentRadiusM: number,
  ): Vec2 | null {
    if (!isSupportedPoint(doorPosition)) return null
    if (!isSupportedNumber(agentRadiusM) || agentRadiusM < 0) {
      throw new RangeError('Радиус выходящего агента должен быть неотрицательным конечным числом')
    }
    this.ensureGrid()
    this.doorPoint.x = doorPosition.x
    this.doorPoint.y = doorPosition.y
    const startPoints = this.collectDoorStarts(doorPosition, agentRadiusM)
    if (startPoints.length === 0) return null

    if (
      this.isCandidateAllowed(
        agentIndex,
        doorPosition.x,
        doorPosition.y,
        agentRadiusM,
        startPoints,
      )
    ) {
      return { x: doorPosition.x, y: doorPosition.y }
    }

    const step = this.options.stepM
    const maxRadius = this.options.maxSearchRadiusM
    if (maxRadius <= 0) return null
    const ringCount = Math.ceil(maxRadius / step)
    const criticalAngles: number[] = []
    const criticalRadii: number[] = []
    const gapCuts: number[] = []
    let criticalRadiiReady = false
    let refinementBudget = MAX_RADIAL_REFINEMENT_PROBES
    const gapStride = Math.max(
      1,
      Math.ceil(ringCount / MAX_RADIAL_REFINEMENT_PROBES),
    )
    const refinableGapCount = Math.ceil(ringCount / gapStride)
    const gapProbeQuota = Math.max(
      1,
      Math.floor(MAX_RADIAL_REFINEMENT_PROBES / refinableGapCount),
    )

    const refineGap = (
      gapOrdinal: number,
      gapStart: number,
      gapEnd: number,
    ): Vec2 | null => {
      if (gapOrdinal % gapStride !== 0) return null
      if (!(gapEnd - gapStart > RADIUS_EPSILON)) return null
      if (refinementBudget <= 0) return null
      if (!criticalRadiiReady) {
        this.collectCriticalRadii(
          agentIndex,
          doorPosition,
          agentRadiusM,
          maxRadius,
          criticalRadii,
        )
        sortAndDedupeRadii(criticalRadii)
        criticalRadiiReady = true
      }
      gapCuts.length = 0
      gapCuts.push(gapStart)
      for (const radius of criticalRadii) {
        if (
          radius > gapStart + RADIUS_EPSILON &&
          radius < gapEnd - RADIUS_EPSILON
        ) {
          gapCuts.push(radius)
        }
      }
      gapCuts.push(gapEnd)
      const subIntervalCount = gapCuts.length - 1
      const probesForGap = Math.min(
        gapProbeQuota,
        refinementBudget,
        subIntervalCount,
      )
      if (probesForGap <= 0) return null
      for (let probeIndex = 0; probeIndex < probesForGap; probeIndex += 1) {
        let subIntervalIndex: number
        if (probesForGap === subIntervalCount) {
          subIntervalIndex = probeIndex
        } else if (probesForGap === 1) {
          const target = (gapStart + gapEnd) / 2
          subIntervalIndex = 0
          while (
            subIntervalIndex < subIntervalCount - 1 &&
            gapCuts[subIntervalIndex + 1]! < target
          ) {
            subIntervalIndex += 1
          }
        } else {
          subIntervalIndex = Math.floor(
            (probeIndex * (subIntervalCount - 1)) / (probesForGap - 1),
          )
        }
        const startRadius = gapCuts[subIntervalIndex]!
        const endRadius = gapCuts[subIntervalIndex + 1]!
        if (!(endRadius - startRadius > RADIUS_EPSILON)) continue
        const probeRadius = (startRadius + endRadius) / 2
        refinementBudget -= 1
        const found = this.tryPositionAtRadius(
          agentIndex,
          doorPosition,
          probeRadius,
          agentRadiusM,
          startPoints,
          criticalAngles,
        )
        if (found) return found
      }
      return null
    }

    for (let ring = 1; ring <= ringCount; ring += 1) {
      const distance = Math.min(ring * step, maxRadius)
      const found = this.tryPositionAtRadius(
        agentIndex,
        doorPosition,
        distance,
        agentRadiusM,
        startPoints,
        criticalAngles,
      )
      if (found) return found
      if (ring === 1) {
        const inner = refineGap(0, 0, distance)
        if (inner) return inner
      }
      if (ring < ringCount) {
        const nextDistance = Math.min((ring + 1) * step, maxRadius)
        const refined = refineGap(ring, distance, nextDistance)
        if (refined) return refined
      }
    }
    return null
  }

  private tryPositionAtRadius(
    agentIndex: number,
    doorPosition: Vec2,
    distance: number,
    agentRadiusM: number,
    startPoints: readonly Vec2[],
    criticalAngles: number[],
  ): Vec2 | null {
    const directions = this.options.directionsPerRing
    for (let direction = 0; direction < directions; direction += 1) {
      const x = doorPosition.x + this.directionsX[direction]! * distance
      const y = doorPosition.y + this.directionsY[direction]! * distance
      if (
        this.isCandidateAllowed(
          agentIndex,
          x,
          y,
          agentRadiusM,
          startPoints,
        )
      ) {
        return { x, y }
      }
    }

    criticalAngles.length = 0
    this.collectCriticalAngles(
      doorPosition.x,
      doorPosition.y,
      distance,
      agentRadiusM,
      agentIndex,
      true,
      criticalAngles,
    )
    const uniqueCount = sortAndDedupeAngles(criticalAngles)
    for (let index = 0; index < uniqueCount; index += 1) {
      const startAngle = criticalAngles[index]!
      const endAngle =
        index + 1 < uniqueCount
          ? criticalAngles[index + 1]!
          : criticalAngles[0]! + FULL_TURN
      if (endAngle - startAngle <= ANGLE_EPSILON) continue
      const angle = ((startAngle + endAngle) / 2) % FULL_TURN
      const x = doorPosition.x + Math.cos(angle) * distance
      const y = doorPosition.y + Math.sin(angle) * distance
      if (
        this.isCandidateAllowed(
          agentIndex,
          x,
          y,
          agentRadiusM,
          startPoints,
        )
      ) {
        return { x, y }
      }
    }
    return null
  }

  private ensureGrid(): void {
    if (this.grid) return
    let maxRadius = 0
    for (let index = 0; index < this.count; index += 1) {
      const radius = this.snapshot.radiusM[index]!
      if (radius > maxRadius) maxRadius = radius
    }
    this.maxNeighborRadiusM = maxRadius
    const active = new Uint8Array(this.count)
    for (let index = 0; index < this.count; index += 1) {
      active[index] =
        this.initialActiveMask[index] && !this.removed.has(index) ? 1 : 0
    }
    const grid = new SpatialHashGrid({
      bounds: this.map.bounds,
      cellSizeM: this.options.spatialCellSizeM,
    })
    grid.rebuild(this.count, this.snapshot.x, this.snapshot.y, active)
    this.grid = grid
  }

  private collectCriticalAngles(
    centerX: number,
    centerY: number,
    ringRadius: number,
    agentRadiusM: number,
    agentIndex: number,
    includeOccupants: boolean,
    angles: number[],
  ): void {
    const blockRadius = agentRadiusM + GEOMETRY_EPSILON
    addBoundsBoundaryAngles(
      centerX,
      centerY,
      ringRadius,
      blockRadius,
      this.map,
      angles,
    )
    for (const segment of this.obstacleSegments) {
      addSegmentBoundaryAngles(
        centerX,
        centerY,
        ringRadius,
        blockRadius,
        segment,
        angles,
      )
    }

    if (!includeOccupants) return
    const grid = this.grid!
    const queryRadius =
      ringRadius + agentRadiusM + this.maxNeighborRadiusM + GEOMETRY_EPSILON
    grid.forEachInCircle(centerX, centerY, queryRadius, (neighborIndex, deltaX, deltaY, distanceSquared) => {
      if (neighborIndex === agentIndex) return true
      if (this.removed.has(neighborIndex)) return true
      const neighborRadius = this.snapshot.radiusM[neighborIndex]!
      const required = agentRadiusM + neighborRadius
      if (required <= 0) return true
      const centerDistance = Math.sqrt(distanceSquared)
      if (
        centerDistance > ringRadius + required + ANGLE_EPSILON ||
        centerDistance < Math.abs(ringRadius - required) - ANGLE_EPSILON
      ) {
        return true
      }
      addCircleBoundaryAngles(
        centerX,
        centerY,
        ringRadius,
        centerX + deltaX,
        centerY + deltaY,
        required,
        angles,
      )
      return true
    })

    for (const [placedIndex, placed] of this.placed) {
      if (placedIndex === agentIndex) continue
      if (this.removed.has(placedIndex)) continue
      const required = agentRadiusM + placed.radiusM
      if (required <= 0) continue
      const distance = Math.hypot(placed.x - centerX, placed.y - centerY)
      if (
        distance > ringRadius + required + ANGLE_EPSILON ||
        distance < Math.abs(ringRadius - required) - ANGLE_EPSILON
      ) {
        continue
      }
      addCircleBoundaryAngles(
        centerX,
        centerY,
        ringRadius,
        placed.x,
        placed.y,
        required,
        angles,
      )
    }
  }

  private collectCriticalRadii(
    agentIndex: number,
    doorPosition: Vec2,
    agentRadiusM: number,
    maxSearchRadiusM: number,
    radii: number[],
  ): void {
    const blockRadius = agentRadiusM + GEOMETRY_EPSILON
    const centerX = doorPosition.x
    const centerY = doorPosition.y
    const pushRadius = (value: number): void => {
      if (!Number.isFinite(value)) return
      if (value <= RADIUS_EPSILON) return
      if (value > maxSearchRadiusM + RADIUS_EPSILON) return
      radii.push(value)
    }
    const pushCircleRadii = (
      pointX: number,
      pointY: number,
      circleRadius: number,
    ): void => {
      const distance = Math.hypot(pointX - centerX, pointY - centerY)
      if (!Number.isFinite(distance)) return
      if (circleRadius > 0) {
        pushRadius(Math.abs(distance - circleRadius))
        pushRadius(distance + circleRadius)
      } else {
        pushRadius(distance)
      }
    }

    const { bounds } = this.map
    const left = bounds.x + blockRadius
    const right = bounds.x + bounds.width - blockRadius
    const bottom = bounds.y + blockRadius
    const top = bounds.y + bounds.height - blockRadius
    if (
      Number.isFinite(left) &&
      Number.isFinite(right) &&
      Number.isFinite(bottom) &&
      Number.isFinite(top)
    ) {
      pushRadius(Math.abs(left - centerX))
      pushRadius(Math.abs(right - centerX))
      pushRadius(Math.abs(bottom - centerY))
      pushRadius(Math.abs(top - centerY))
      for (const cornerX of [left, right]) {
        for (const cornerY of [bottom, top]) {
          pushRadius(
            Math.hypot(cornerX - centerX, cornerY - centerY),
          )
        }
      }
    }

    for (const segment of this.obstacleSegments) {
      const { start, end } = segment
      pushCircleRadii(start.x, start.y, blockRadius)
      pushCircleRadii(end.x, end.y, blockRadius)
      const dx = end.x - start.x
      const dy = end.y - start.y
      const length = Math.hypot(dx, dy)
      if (!(length > 0) || !Number.isFinite(length)) continue
      const normalX = -dy / length
      const normalY = dx / length
      const offset = normalX * (centerX - start.x) + normalY * (centerY - start.y)
      for (const sign of [-1, 1]) {
        pushRadius(Math.abs(offset - sign * blockRadius))
        const shiftX = normalX * sign * blockRadius
        const shiftY = normalY * sign * blockRadius
        pushCircleRadii(start.x + shiftX, start.y + shiftY, 0)
        pushCircleRadii(end.x + shiftX, end.y + shiftY, 0)
      }
    }

    const grid = this.grid!
    const queryRadius =
      maxSearchRadiusM + agentRadiusM + this.maxNeighborRadiusM + GEOMETRY_EPSILON
    grid.forEachInCircle(centerX, centerY, queryRadius, (neighborIndex, _deltaX, _deltaY, distanceSquared) => {
      if (neighborIndex === agentIndex) return true
      if (this.removed.has(neighborIndex)) return true
      const required = agentRadiusM + this.snapshot.radiusM[neighborIndex]!
      if (required <= 0) return true
      const distance = Math.sqrt(distanceSquared)
      pushRadius(Math.abs(distance - required))
      pushRadius(distance + required)
      return true
    })

    for (const [placedIndex, placed] of this.placed) {
      if (placedIndex === agentIndex) continue
      if (this.removed.has(placedIndex)) continue
      const required = agentRadiusM + placed.radiusM
      if (required <= 0) continue
      pushCircleRadii(placed.x, placed.y, required)
    }
  }

  private collectDoorStarts(doorPosition: Vec2, agentRadiusM: number): Vec2[] {
    const starts: Vec2[] = []
    if (checkPosition(this.map, doorPosition, agentRadiusM).allowed) {
      starts.push({ x: doorPosition.x, y: doorPosition.y })
    }
    if (agentRadiusM <= 0) return starts

    const criticalAngles: number[] = []
    let sampledUniformFallback = false
    for (const fraction of START_RING_FRACTIONS) {
      const ringRadius = agentRadiusM * fraction
      if (!(ringRadius > 0)) continue
      criticalAngles.length = 0
      this.collectCriticalAngles(
        doorPosition.x,
        doorPosition.y,
        ringRadius,
        agentRadiusM,
        -1,
        false,
        criticalAngles,
      )
      const addStartAt = (x: number, y: number): void => {
        const point = { x, y }
        if (checkPosition(this.map, point, agentRadiusM).allowed) {
          starts.push(point)
        }
      }
      if (criticalAngles.length === 0) {
        if (!sampledUniformFallback) {
          sampledUniformFallback = true
          const directionCount = this.options.directionsPerRing
          for (let direction = 0; direction < directionCount; direction += 1) {
            addStartAt(
              doorPosition.x + this.directionsX[direction]! * ringRadius,
              doorPosition.y + this.directionsY[direction]! * ringRadius,
            )
          }
        }
        continue
      }
      const uniqueCount = sortAndDedupeAngles(criticalAngles)
      for (let index = 0; index < uniqueCount; index += 1) {
        const startAngle = criticalAngles[index]!
        const endAngle =
          index + 1 < uniqueCount
            ? criticalAngles[index + 1]!
            : criticalAngles[0]! + FULL_TURN
        if (endAngle - startAngle <= ANGLE_EPSILON) continue
        const angle = ((startAngle + endAngle) / 2) % FULL_TURN
        addStartAt(
          doorPosition.x + Math.cos(angle) * ringRadius,
          doorPosition.y + Math.sin(angle) * ringRadius,
        )
      }
    }
    return starts
  }

  private isCandidateAllowed(
    agentIndex: number,
    x: number,
    y: number,
    radiusM: number,
    startPoints: readonly Vec2[],
  ): boolean {
    const point = this.candidatePoint
    point.x = x
    point.y = y
    if (!checkPosition(this.map, point, radiusM).allowed) return false

    const grid = this.grid!
    const maxNeighborRadius = this.maxNeighborRadiusM
    const queryRadius = radiusM + maxNeighborRadius
    let blocked = false
    const visitor = (
      neighborIndex: number,
      _deltaX: number,
      _deltaY: number,
      distanceSquared: number,
    ): boolean => {
      if (neighborIndex === agentIndex) return true
      if (this.removed.has(neighborIndex)) return true
      const neighborRadius = this.snapshot.radiusM[neighborIndex]!
      const required = radiusM + neighborRadius
      if (distanceSquared < required * required) {
        blocked = true
        return false
      }
      return true
    }
    grid.forEachInCircle(x, y, queryRadius, visitor)
    if (blocked) return false

    for (const [placedIndex, placed] of this.placed) {
      if (placedIndex === agentIndex) continue
      if (this.removed.has(placedIndex)) continue
      const dx = placed.x - x
      const dy = placed.y - y
      const required = radiusM + placed.radiusM
      if (dx * dx + dy * dy < required * required) return false
    }

    for (const start of startPoints) {
      if (checkPath(this.map, start, point, radiusM).allowed) return true
    }
    return false
  }

  /** Фиксирует успешное размещение выведенного агента для последующих проверок. */
  commitPlacement(agentIndex: number, x: number, y: number, radiusM: number): void {
    this.placed.set(agentIndex, { x, y, radiusM })
    this.removed.delete(agentIndex)
  }
}
