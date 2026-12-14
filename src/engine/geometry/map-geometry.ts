import type { Vec2 } from '@/models/common'
import type { MapEntity, MapObstacle } from '@/models/map'
import {
  GEOMETRY_EPSILON,
  boundsClearance,
  distanceBetweenSegments,
  distancePointToSegments,
  getNormalizedPolygonSegments,
  isFinitePoint,
  isPointInFilledSegments,
  isSupportedBounds,
  isSupportedPoint,
  type GeometrySegment,
} from './primitives'

export type PositionBlockReason =
  | 'INVALID_POSITION'
  | 'UNSUPPORTED_COORDINATES'
  | 'OUTSIDE_BOUNDS'
  | 'MAP_BOUNDARY'
  | 'WALL'
  | 'OBSTACLE'

export interface PositionCheckResult {
  allowed: boolean
  reason: PositionBlockReason | null
  obstacleId: string | null
}

export type MapGeometryIssueCode =
  | 'INVALID_BOUNDS'
  | 'INVALID_OBSTACLE'
  | 'INVALID_POINT'
  | 'POINT_OUTSIDE_BOUNDS'
  | 'POINT_ON_BOUNDARY'
  | 'POINT_ON_WALL'
  | 'POINT_IN_OBSTACLE'

export interface MapGeometryIssue {
  code: MapGeometryIssueCode
  message: string
  field: string
  obstacleId?: string
  pointId?: string
}

export interface MapGeometryValidationResult {
  valid: boolean
  issues: MapGeometryIssue[]
}

interface PreparedObstacle {
  snapshot: number[]
  closed: boolean
  segments: readonly GeometrySegment[]
}

const preparedObstacleCache = new WeakMap<MapObstacle, PreparedObstacle>()

function allowedResult(): PositionCheckResult {
  return { allowed: true, reason: null, obstacleId: null }
}

function blockedResult(
  reason: PositionBlockReason,
  obstacleId: string | null = null,
): PositionCheckResult {
  return { allowed: false, reason, obstacleId }
}

function assertRadius(radius: number): void {
  if (!Number.isFinite(radius) || radius < 0) {
    throw new RangeError('Радиус должен быть конечным неотрицательным числом')
  }
}

function hasSupportedVertices(obstacle: MapObstacle): boolean {
  return obstacle.vertices.every(isSupportedPoint)
}

function createVerticesSnapshot(vertices: readonly Vec2[]): number[] {
  const snapshot = new Array<number>(vertices.length * 2)
  vertices.forEach((vertex, index) => {
    snapshot[index * 2] = vertex.x
    snapshot[index * 2 + 1] = vertex.y
  })
  return snapshot
}

function matchesVerticesSnapshot(
  vertices: readonly Vec2[],
  snapshot: readonly number[],
): boolean {
  if (snapshot.length !== vertices.length * 2) return false
  for (let index = 0; index < vertices.length; index += 1) {
    const vertex = vertices[index]!
    if (vertex.x !== snapshot[index * 2] || vertex.y !== snapshot[index * 2 + 1]) {
      return false
    }
  }
  return true
}

function prepareObstacle(obstacle: MapObstacle): PreparedObstacle {
  const cached = preparedObstacleCache.get(obstacle)
  if (
    cached &&
    cached.closed === obstacle.closed &&
    matchesVerticesSnapshot(obstacle.vertices, cached.snapshot)
  ) {
    return cached
  }

  const { vertices } = obstacle
  let segments: readonly GeometrySegment[]

  if (!hasSupportedVertices(obstacle)) {
    segments = []
  } else if (obstacle.closed) {
    segments = vertices.length < 3 ? [] : getNormalizedPolygonSegments(vertices)
  } else {
    const openSegments: GeometrySegment[] = []
    if (vertices.length >= 2) {
      for (let index = 0; index < vertices.length - 1; index += 1) {
        const start = vertices[index]!
        const end = vertices[index + 1]!
        openSegments.push({
          start: { x: start.x, y: start.y },
          end: { x: end.x, y: end.y },
        })
      }
    }
    segments = openSegments
  }

  const prepared: PreparedObstacle = {
    snapshot: createVerticesSnapshot(vertices),
    closed: obstacle.closed,
    segments,
  }
  preparedObstacleCache.set(obstacle, prepared)
  return prepared
}

function checkObstacleAtPosition(
  map: MapEntity,
  position: Vec2,
  radius: number,
): PositionCheckResult | null {
  const contactDistance = radius + GEOMETRY_EPSILON
  if (!Number.isFinite(contactDistance)) return blockedResult('UNSUPPORTED_COORDINATES')

  for (const obstacle of map.obstacles) {
    if (!hasSupportedVertices(obstacle)) {
      return blockedResult('UNSUPPORTED_COORDINATES', obstacle.id)
    }
    const prepared = prepareObstacle(obstacle)

    if (obstacle.closed) {
      if (obstacle.vertices.length < 3 || prepared.segments.length === 0) continue
      const filled = isPointInFilledSegments(position, prepared.segments, GEOMETRY_EPSILON)
      const clearance = distancePointToSegments(position, prepared.segments)
      if (!Number.isFinite(clearance)) {
        return blockedResult('UNSUPPORTED_COORDINATES', obstacle.id)
      }
      if (filled || clearance <= contactDistance) {
        return blockedResult('OBSTACLE', obstacle.id)
      }
    } else {
      if (prepared.segments.length === 0) continue
      const clearance = distancePointToSegments(position, prepared.segments)
      if (!Number.isFinite(clearance)) {
        return blockedResult('UNSUPPORTED_COORDINATES', obstacle.id)
      }
      if (clearance <= contactDistance) {
        return blockedResult('WALL', obstacle.id)
      }
    }
  }

  return null
}

/**
 * Проверяет размещение точки или диска радиуса radius.
 * Касание границы карты, стены или препятствия запрещено.
 */
export function checkPosition(
  map: MapEntity,
  position: Vec2,
  radius = 0,
): PositionCheckResult {
  assertRadius(radius)
  if (!isFinitePoint(position)) return blockedResult('INVALID_POSITION')
  if (!isSupportedPoint(position) || !isSupportedBounds(map.bounds)) {
    return blockedResult('UNSUPPORTED_COORDINATES')
  }

  const clearance = boundsClearance(map.bounds, position)
  if (!Number.isFinite(clearance)) return blockedResult('UNSUPPORTED_COORDINATES')
  if (clearance < 0) return blockedResult('OUTSIDE_BOUNDS')
  const boundaryLimit = radius + GEOMETRY_EPSILON
  if (!Number.isFinite(boundaryLimit)) return blockedResult('UNSUPPORTED_COORDINATES')
  if (clearance <= boundaryLimit) {
    return blockedResult('MAP_BOUNDARY')
  }

  const obstacleBlock = checkObstacleAtPosition(map, position, radius)
  if (obstacleBlock) return obstacleBlock

  return allowedResult()
}

export function isPositionAllowed(map: MapEntity, position: Vec2, radius = 0): boolean {
  return checkPosition(map, position, radius).allowed
}

/** Допустимость именованной точки карты: строго внутри области и вне стен и препятствий. */
export function checkPointPlacement(map: MapEntity, position: Vec2): PositionCheckResult {
  return checkPosition(map, position, 0)
}

export function isPointAllowed(map: MapEntity, position: Vec2): boolean {
  return checkPointPlacement(map, position).allowed
}

/**
 * Проверяет проход диска вдоль отрезка from → to, включая пересечение стен
 * и препятствий боковой поверхностью диска при свободной осевой линии.
 */
export function checkPath(
  map: MapEntity,
  from: Vec2,
  to: Vec2,
  radius = 0,
): PositionCheckResult {
  assertRadius(radius)
  const fromCheck = checkPosition(map, from, radius)
  if (!fromCheck.allowed) return fromCheck

  const toCheck = checkPosition(map, to, radius)
  if (!toCheck.allowed) return toCheck

  const contactDistance = radius + GEOMETRY_EPSILON
  if (!Number.isFinite(contactDistance)) {
    return blockedResult('UNSUPPORTED_COORDINATES')
  }
  for (const obstacle of map.obstacles) {
    if (!hasSupportedVertices(obstacle)) {
      return blockedResult('UNSUPPORTED_COORDINATES', obstacle.id)
    }
    const prepared = prepareObstacle(obstacle)
    for (const segment of prepared.segments) {
      const distance = distanceBetweenSegments(from, to, segment.start, segment.end)
      if (!Number.isFinite(distance)) {
        return blockedResult('UNSUPPORTED_COORDINATES', obstacle.id)
      }
      if (distance <= contactDistance) {
        return blockedResult(obstacle.closed ? 'OBSTACLE' : 'WALL', obstacle.id)
      }
    }
  }

  return allowedResult()
}

export function isPathAllowed(
  map: MapEntity,
  from: Vec2,
  to: Vec2,
  radius = 0,
): boolean {
  return checkPath(map, from, to, radius).allowed
}

/** Расстояние от точки до запрещённой геометрии препятствия (0 внутри заполненного). */
export function distanceToObstacle(
  point: Vec2,
  obstacle: MapObstacle,
  tolerance = GEOMETRY_EPSILON,
): number {
  if (
    !isSupportedPoint(point) ||
    !Number.isFinite(tolerance) ||
    !hasSupportedVertices(obstacle)
  ) {
    return Number.NaN
  }

  const prepared = prepareObstacle(obstacle)
  if (
    obstacle.closed &&
    prepared.segments.length > 0 &&
    isPointInFilledSegments(point, prepared.segments, tolerance)
  ) {
    return 0
  }
  if (prepared.segments.length === 0) return Number.POSITIVE_INFINITY
  return distancePointToSegments(point, prepared.segments)
}

function obstacleLabel(map: MapEntity, obstacleId: string | null): string {
  if (!obstacleId) return ''
  const obstacle = map.obstacles.find((item) => item.id === obstacleId)
  if (!obstacle) return obstacleId
  const name = obstacle.name.trim()
  return name ? `«${name}» (${obstacle.id})` : obstacle.id
}

/**
 * Проверяет геометрию карты и допустимость её точек.
 * Пересечения, вложенность и самопересечения контуров ошибками не считаются.
 */
export function validateMapGeometry(map: MapEntity): MapGeometryValidationResult {
  const issues: MapGeometryIssue[] = []
  const { bounds } = map
  const boundsValid = isSupportedBounds(bounds)

  if (!boundsValid) {
    issues.push({
      code: 'INVALID_BOUNDS',
      message:
        'Границы карты должны быть конечными в поддерживаемом диапазоне, а ширина и высота — положительными',
      field: 'bounds',
    })
  }

  map.obstacles.forEach((obstacle, index) => {
    const minimumVertices = obstacle.closed ? 3 : 2
    if (obstacle.vertices.length < minimumVertices) {
      issues.push({
        code: 'INVALID_OBSTACLE',
        message: obstacle.closed
          ? 'Замкнутое препятствие должно содержать не менее трёх вершин'
          : 'Открытая стена должна содержать не менее двух вершин',
        field: `obstacles.${index}.vertices`,
        obstacleId: obstacle.id,
      })
      return
    }
    if (!hasSupportedVertices(obstacle)) {
      issues.push({
        code: 'INVALID_OBSTACLE',
        message:
          'Координаты вершин препятствия должны быть конечными и лежать в поддерживаемом диапазоне',
        field: `obstacles.${index}.vertices`,
        obstacleId: obstacle.id,
      })
    }
  })

  map.points.forEach((point, index) => {
    const field = `points.${index}.position`
    if (!isSupportedPoint(point.position)) {
      issues.push({
        code: 'INVALID_POINT',
        message: `Точка «${point.name}» (${point.id}) должна иметь конечные координаты в поддерживаемом диапазоне`,
        field,
        pointId: point.id,
      })
      return
    }
    if (!boundsValid) return

    const result = checkPointPlacement(map, point.position)
    if (result.allowed) return

    switch (result.reason) {
      case 'OUTSIDE_BOUNDS':
        issues.push({
          code: 'POINT_OUTSIDE_BOUNDS',
          message: `Точка «${point.name}» (${point.id}) находится вне границ карты`,
          field,
          pointId: point.id,
        })
        break
      case 'MAP_BOUNDARY':
        issues.push({
          code: 'POINT_ON_BOUNDARY',
          message: `Точка «${point.name}» (${point.id}) не может находиться на границе карты`,
          field,
          pointId: point.id,
        })
        break
      case 'WALL':
        issues.push({
          code: 'POINT_ON_WALL',
          message: `Точка «${point.name}» (${point.id}) лежит на стене ${obstacleLabel(map, result.obstacleId)}`,
          field,
          pointId: point.id,
          ...(result.obstacleId ? { obstacleId: result.obstacleId } : {}),
        })
        break
      case 'OBSTACLE':
        issues.push({
          code: 'POINT_IN_OBSTACLE',
          message: `Точка «${point.name}» (${point.id}) находится внутри или на границе препятствия ${obstacleLabel(map, result.obstacleId)}`,
          field,
          pointId: point.id,
          ...(result.obstacleId ? { obstacleId: result.obstacleId } : {}),
        })
        break
      case 'INVALID_POSITION':
        issues.push({
          code: 'INVALID_POINT',
          message: `Точка «${point.name}» (${point.id}) должна иметь конечные координаты`,
          field,
          pointId: point.id,
        })
        break
      case 'UNSUPPORTED_COORDINATES':
        break
      case null:
        break
    }
  })

  return { valid: issues.length === 0, issues }
}
