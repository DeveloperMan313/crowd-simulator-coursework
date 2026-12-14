import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import {
  GEOMETRY_EPSILON,
  distanceBetweenSegments,
  distancePointToSegments,
  getNormalizedPolygonSegments,
  isPointInFilledSegments,
  isSupportedBounds,
  isSupportedNumber,
  isSupportedPoint,
  type GeometrySegment,
} from '@/engine/geometry'

interface PreparedObstacle {
  readonly closed: boolean
  readonly segments: readonly GeometrySegment[]
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

function assertRadius(radiusM: number): void {
  if (!isSupportedNumber(radiusM) || radiusM < 0) {
    throw new RangeError('Радиус диска должен быть неотрицательным конечным числом')
  }
}

function exactSum2(first: number, second: number): number {
  const sum = second + first
  const virtualSecond = sum - second
  const error = second - (sum - virtualSecond) + (first - virtualSecond)
  return error === 0 ? sum : sum + error
}

function exactSum3(first: number, second: number, third: number): number {
  // Повторяет порядок точного суммирования boundsClearance из публичной геометрии.
  let value = second
  const sum1 = value + first
  const virtual1 = sum1 - value
  const error1 = value - (sum1 - virtual1) + (first - virtual1)
  if (error1 === 0) {
    value = third
    const sum2 = value + sum1
    const virtual2 = sum2 - value
    const error2 = value - (sum2 - virtual2) + (sum1 - virtual2)
    return error2 === 0 ? sum2 : sum2 + error2
  }

  value = third
  const sumA = value + error1
  const virtualA = sumA - value
  const errorA = value - (sumA - virtualA) + (error1 - virtualA)

  const sumB = sumA + sum1
  const virtualB = sumB - sumA
  const errorB = sumA - (sumB - virtualB) + (sum1 - virtualB)

  let result = sumB
  if (errorB !== 0) result += errorB
  if (errorA !== 0) result += errorA
  return result
}

function segmentsBounds(segments: readonly GeometrySegment[]): {
  minX: number
  minY: number
  maxX: number
  maxY: number
} {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const segment of segments) {
    if (segment.start.x < minX) minX = segment.start.x
    if (segment.start.y < minY) minY = segment.start.y
    if (segment.end.x < minX) minX = segment.end.x
    if (segment.end.y < minY) minY = segment.end.y
    if (segment.start.x > maxX) maxX = segment.start.x
    if (segment.start.y > maxY) maxY = segment.start.y
    if (segment.end.x > maxX) maxX = segment.end.x
    if (segment.end.y > maxY) maxY = segment.end.y
  }
  return { minX, minY, maxX, maxY }
}

/**
 * Подготовленная геометрия карты для физики: использует публичные примитивы
 * геометрии и обеспечивает проверки диска и его перемещения без выделений
 * памяти в горячем цикле. Снимок препятствий фиксируется при создании.
 */
export class PreparedPhysicsGeometry {
  private readonly boundsX: number
  private readonly boundsY: number
  private readonly boundsWidth: number
  private readonly boundsHeight: number
  private readonly obstacles: readonly PreparedObstacle[]
  private readonly unsupported: boolean
  private readonly fromPoint: Vec2 = { x: 0, y: 0 }
  private readonly toPoint: Vec2 = { x: 0, y: 0 }
  private readonly pointScratch: Vec2 = { x: 0, y: 0 }

  constructor(map: MapEntity) {
    if (!isSupportedBounds(map.bounds)) {
      throw new RangeError('Границы карты должны быть конечными и положительными')
    }
    this.boundsX = map.bounds.x
    this.boundsY = map.bounds.y
    this.boundsWidth = map.bounds.width
    this.boundsHeight = map.bounds.height

    let unsupported = false
    const obstacles: PreparedObstacle[] = []
    for (const obstacle of map.obstacles) {
      if (!obstacle.vertices.every(isSupportedPoint)) {
        unsupported = true
        continue
      }
      let segments: GeometrySegment[]
      if (obstacle.closed) {
        if (obstacle.vertices.length < 3) continue
        const normalized = getNormalizedPolygonSegments(obstacle.vertices)
        if (normalized.length === 0) continue
        segments = normalized.map((segment) => ({
          start: { x: segment.start.x, y: segment.start.y },
          end: { x: segment.end.x, y: segment.end.y },
        }))
      } else {
        segments = []
        for (let index = 0; index < obstacle.vertices.length - 1; index += 1) {
          const start = obstacle.vertices[index]!
          const end = obstacle.vertices[index + 1]!
          segments.push({
            start: { x: start.x, y: start.y },
            end: { x: end.x, y: end.y },
          })
        }
        if (segments.length === 0) continue
      }
      const bounds = segmentsBounds(segments)
      obstacles.push({
        closed: obstacle.closed,
        segments,
        ...bounds,
      })
    }
    this.obstacles = obstacles
    this.unsupported = unsupported
  }

  /** Разрешено ли размещение диска радиуса `radiusM` в точке. */
  isPositionAllowed(x: number, y: number, radiusM: number): boolean {
    assertRadius(radiusM)
    if (this.unsupported) return false
    if (!isSupportedNumber(x) || !isSupportedNumber(y)) return false
    const limit = radiusM + GEOMETRY_EPSILON
    if (!Number.isFinite(limit)) return false
    const left = exactSum2(x, -this.boundsX)
    const right = exactSum3(this.boundsX, this.boundsWidth, -x)
    const bottom = exactSum2(y, -this.boundsY)
    const top = exactSum3(this.boundsY, this.boundsHeight, -y)
    const clearance = Math.min(left, right, bottom, top)
    if (!Number.isFinite(clearance) || clearance <= limit) return false

    const point = this.pointScratch
    point.x = x
    point.y = y
    for (const obstacle of this.obstacles) {
      if (
        (x < obstacle.minX && obstacle.minX - x > limit) ||
        (x > obstacle.maxX && x - obstacle.maxX > limit) ||
        (y < obstacle.minY && obstacle.minY - y > limit) ||
        (y > obstacle.maxY && y - obstacle.maxY > limit)
      ) {
        continue
      }
      if (
        obstacle.closed &&
        isPointInFilledSegments(point, obstacle.segments, GEOMETRY_EPSILON)
      ) {
        return false
      }
      const clearance = distancePointToSegments(point, obstacle.segments)
      if (!Number.isFinite(clearance) || clearance <= limit) {
        return false
      }
    }
    return true
  }

  /**
   * Разрешён ли проход диска радиуса `radiusM` вдоль отрезка from → to:
   * оба конца допустимы, боковая поверхность диска не пересекает препятствия.
   */
  isPathAllowed(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    radiusM: number,
  ): boolean {
    assertRadius(radiusM)
    if (this.unsupported) return false
    if (
      !isSupportedNumber(fromX) ||
      !isSupportedNumber(fromY) ||
      !isSupportedNumber(toX) ||
      !isSupportedNumber(toY)
    ) {
      return false
    }
    if (!this.isPositionAllowed(fromX, fromY, radiusM)) return false
    if (!this.isPositionAllowed(toX, toY, radiusM)) return false
    if (fromX === toX && fromY === toY) return true
    if (this.obstacles.length === 0) return true

    const limit = radiusM + GEOMETRY_EPSILON
    if (!Number.isFinite(limit)) return false
    const pathMinX = Math.min(fromX, toX)
    const pathMaxX = Math.max(fromX, toX)
    const pathMinY = Math.min(fromY, toY)
    const pathMaxY = Math.max(fromY, toY)
    const from = this.fromPoint
    const to = this.toPoint
    from.x = fromX
    from.y = fromY
    to.x = toX
    to.y = toY

    for (const obstacle of this.obstacles) {
      if (
        (obstacle.maxX < pathMinX &&
          pathMinX - obstacle.maxX > limit) ||
        (obstacle.minX > pathMaxX &&
          obstacle.minX - pathMaxX > limit) ||
        (obstacle.maxY < pathMinY &&
          pathMinY - obstacle.maxY > limit) ||
        (obstacle.minY > pathMaxY &&
          obstacle.minY - pathMaxY > limit)
      ) {
        continue
      }
      for (const segment of obstacle.segments) {
        const segmentMinX = Math.min(segment.start.x, segment.end.x)
        const segmentMaxX = Math.max(segment.start.x, segment.end.x)
        if (
          (segmentMaxX < pathMinX &&
            pathMinX - segmentMaxX > limit) ||
          (segmentMinX > pathMaxX &&
            segmentMinX - pathMaxX > limit)
        ) {
          continue
        }
        const segmentMinY = Math.min(segment.start.y, segment.end.y)
        const segmentMaxY = Math.max(segment.start.y, segment.end.y)
        if (
          (segmentMaxY < pathMinY &&
            pathMinY - segmentMaxY > limit) ||
          (segmentMinY > pathMaxY &&
            segmentMinY - pathMaxY > limit)
        ) {
          continue
        }
        const distance = distanceBetweenSegments(
          from,
          to,
          segment.start,
          segment.end,
        )
        if (!Number.isFinite(distance) || distance <= limit) return false
      }
    }
    return true
  }
}
