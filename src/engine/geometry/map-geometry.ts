import type { Vec2 } from '@/models/common'
import type { MapEntity, MapObstacle } from '@/models/map'
import {
  GEOMETRY_EPSILON,
  boundsClearance,
  distanceBetweenSegments,
  distancePointToPolyline,
  isFinitePoint,
  isPointInFilledPolygon,
} from './primitives'

export type PositionBlockReason =
  | 'INVALID_POSITION'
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

interface ObstacleSegment {
  start: Vec2
  end: Vec2
}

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

function hasFiniteVertices(obstacle: MapObstacle): boolean {
  return obstacle.vertices.every(isFinitePoint)
}

function obstacleSegments(obstacle: MapObstacle): ObstacleSegment[] {
  const { vertices } = obstacle
  const segments: ObstacleSegment[] = []
  if (!hasFiniteVertices(obstacle)) return segments

  if (obstacle.closed) {
    if (vertices.length < 3) return segments
    for (let index = 0; index < vertices.length; index += 1) {
      segments.push({
        start: vertices[index]!,
        end: vertices[(index + 1) % vertices.length]!,
      })
    }
    return segments
  }

  for (let index = 0; index < vertices.length - 1; index += 1) {
    segments.push({ start: vertices[index]!, end: vertices[index + 1]! })
  }
  return segments
}

function checkObstacleAtPosition(
  map: MapEntity,
  position: Vec2,
  radius: number,
): PositionCheckResult | null {
  const contactDistance = radius + GEOMETRY_EPSILON

  for (const obstacle of map.obstacles) {
    if (!hasFiniteVertices(obstacle)) continue

    if (obstacle.closed) {
      if (obstacle.vertices.length < 3) continue
      const filled = isPointInFilledPolygon(position, obstacle.vertices, GEOMETRY_EPSILON)
      const clearance = distancePointToPolyline(position, obstacle.vertices, true)
      if (filled || clearance <= contactDistance) {
        return blockedResult('OBSTACLE', obstacle.id)
      }
    } else {
      if (obstacle.vertices.length < 2) continue
      const clearance = distancePointToPolyline(position, obstacle.vertices, false)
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

  const clearance = boundsClearance(map.bounds, position)
  if (!Number.isFinite(clearance) || clearance < 0) {
    return blockedResult('OUTSIDE_BOUNDS')
  }
  if (clearance <= radius + GEOMETRY_EPSILON) {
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
  for (const obstacle of map.obstacles) {
    const segments = obstacleSegments(obstacle)
    for (const segment of segments) {
      if (
        distanceBetweenSegments(from, to, segment.start, segment.end) <= contactDistance
      ) {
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
  if (!isFinitePoint(point) || !hasFiniteVertices(obstacle)) {
    return Number.POSITIVE_INFINITY
  }

  if (obstacle.closed) {
    if (obstacle.vertices.length < 3) return Number.POSITIVE_INFINITY
    if (isPointInFilledPolygon(point, obstacle.vertices, tolerance)) return 0
    return distancePointToPolyline(point, obstacle.vertices, true)
  }

  if (obstacle.vertices.length < 2) return Number.POSITIVE_INFINITY
  return distancePointToPolyline(point, obstacle.vertices, false)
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
  const boundsValid =
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width > 0 &&
    bounds.height > 0

  if (!boundsValid) {
    issues.push({
      code: 'INVALID_BOUNDS',
      message: 'Границы карты должны быть конечными, а ширина и высота — положительными',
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
    if (!obstacle.vertices.every(isFinitePoint)) {
      issues.push({
        code: 'INVALID_OBSTACLE',
        message: 'Координаты вершин препятствия должны быть конечными',
        field: `obstacles.${index}.vertices`,
        obstacleId: obstacle.id,
      })
    }
  })

  map.points.forEach((point, index) => {
    const field = `points.${index}.position`
    if (!isFinitePoint(point.position)) {
      issues.push({
        code: 'INVALID_POINT',
        message: `Точка «${point.name}» (${point.id}) должна иметь конечные координаты`,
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
      case null:
        break
    }
  })

  return { valid: issues.length === 0, issues }
}
