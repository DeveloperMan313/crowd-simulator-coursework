import type { Vec2 } from '@/models/common'
import type { MapBounds } from '@/models/map'

/** Допуск геометрических вычислений в метрах. */
export const GEOMETRY_EPSILON = 1e-9

export function isFinitePoint(point: Vec2): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y)
}

export function distanceBetweenPoints(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function distancePointToSegment(point: Vec2, start: Vec2, end: Vec2): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return distanceBetweenPoints(point, start)

  const projection = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared
  const t = Math.max(0, Math.min(1, projection))
  const closestX = start.x + dx * t
  const closestY = start.y + dy * t
  return Math.hypot(point.x - closestX, point.y - closestY)
}

export function distanceBetweenSegments(
  aStart: Vec2,
  aEnd: Vec2,
  bStart: Vec2,
  bEnd: Vec2,
): number {
  const ux = aEnd.x - aStart.x
  const uy = aEnd.y - aStart.y
  const vx = bEnd.x - bStart.x
  const vy = bEnd.y - bStart.y
  const wx = aStart.x - bStart.x
  const wy = aStart.y - bStart.y

  const aLengthSquared = ux * ux + uy * uy
  const bLengthSquared = vx * vx + vy * vy

  if (aLengthSquared === 0 && bLengthSquared === 0) {
    return distanceBetweenPoints(aStart, bStart)
  }
  if (aLengthSquared === 0) {
    return distancePointToSegment(aStart, bStart, bEnd)
  }
  if (bLengthSquared === 0) {
    return distancePointToSegment(bStart, aStart, aEnd)
  }

  const uDotV = ux * vx + uy * vy
  const uDotW = ux * wx + uy * wy
  const vDotW = vx * wx + vy * wy
  const denominator = aLengthSquared * bLengthSquared - uDotV * uDotV

  let sNumerator: number
  let sDenominator: number
  let tNumerator: number
  let tDenominator: number

  if (denominator <= 1e-12 * aLengthSquared * bLengthSquared) {
    sNumerator = 0
    sDenominator = 1
    tNumerator = vDotW
    tDenominator = bLengthSquared
  } else {
    sNumerator = uDotV * vDotW - bLengthSquared * uDotW
    tNumerator = aLengthSquared * vDotW - uDotV * uDotW
    sDenominator = denominator
    tDenominator = denominator

    if (sNumerator < 0) {
      sNumerator = 0
      tNumerator = vDotW
      tDenominator = bLengthSquared
    } else if (sNumerator > sDenominator) {
      sNumerator = sDenominator
      tNumerator = vDotW + uDotV
      tDenominator = bLengthSquared
    }
  }

  if (tNumerator < 0) {
    tNumerator = 0
    if (-uDotW < 0) {
      sNumerator = 0
    } else if (-uDotW > aLengthSquared) {
      sNumerator = sDenominator
    } else {
      sNumerator = -uDotW
      sDenominator = aLengthSquared
    }
  } else if (tNumerator > tDenominator) {
    tNumerator = tDenominator
    const shifted = -uDotW + uDotV
    if (shifted < 0) {
      sNumerator = 0
    } else if (shifted > aLengthSquared) {
      sNumerator = sDenominator
    } else {
      sNumerator = shifted
      sDenominator = aLengthSquared
    }
  }

  const s =
    sDenominator === 0 ? 0 : Math.max(0, Math.min(1, sNumerator / sDenominator))
  const t =
    tDenominator === 0 ? 0 : Math.max(0, Math.min(1, tNumerator / tDenominator))

  const aX = aStart.x + s * ux
  const aY = aStart.y + s * uy
  const bX = bStart.x + t * vx
  const bY = bStart.y + t * vy
  return Math.hypot(aX - bX, aY - bY)
}

export function pointOnSegment(
  point: Vec2,
  start: Vec2,
  end: Vec2,
  tolerance = GEOMETRY_EPSILON,
): boolean {
  return distancePointToSegment(point, start, end) <= tolerance
}

export function segmentsIntersect(
  aStart: Vec2,
  aEnd: Vec2,
  bStart: Vec2,
  bEnd: Vec2,
  tolerance = GEOMETRY_EPSILON,
): boolean {
  return distanceBetweenSegments(aStart, aEnd, bStart, bEnd) <= tolerance
}

export function isPointOnPolygonBoundary(
  point: Vec2,
  vertices: readonly Vec2[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (vertices.length < 2) return false
  for (let index = 0; index < vertices.length; index += 1) {
    const start = vertices[index]!
    const end = vertices[(index + 1) % vertices.length]!
    if (pointOnSegment(point, start, end, tolerance)) return true
  }
  return false
}

export function isPointOnPolyline(
  point: Vec2,
  vertices: readonly Vec2[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  for (let index = 0; index < vertices.length - 1; index += 1) {
    const start = vertices[index]!
    const end = vertices[index + 1]!
    if (pointOnSegment(point, start, end, tolerance)) return true
  }
  return false
}

function pointInPolygonInterior(point: Vec2, vertices: readonly Vec2[]): boolean {
  let inside = false
  const count = vertices.length
  for (let index = 0, previous = count - 1; index < count; previous = index, index += 1) {
    const a = vertices[previous]!
    const b = vertices[index]!
    if ((a.y > point.y) !== (b.y > point.y)) {
      const intersectionX = a.x + ((point.y - a.y) * (b.x - a.x)) / (b.y - a.y)
      if (point.x < intersectionX) inside = !inside
    }
  }
  return inside
}

/** Внутренность замкнутого контура по правилу even-odd; граница не входит. */
export function isPointInPolygon(
  point: Vec2,
  vertices: readonly Vec2[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (vertices.length < 3) return false
  if (isPointOnPolygonBoundary(point, vertices, tolerance)) return false
  return pointInPolygonInterior(point, vertices)
}

/** Заполненная замкнутая область по правилу even-odd, включая границу. */
export function isPointInFilledPolygon(
  point: Vec2,
  vertices: readonly Vec2[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (vertices.length < 3) return false
  if (isPointOnPolygonBoundary(point, vertices, tolerance)) return true
  return pointInPolygonInterior(point, vertices)
}

export function distancePointToPolyline(
  point: Vec2,
  vertices: readonly Vec2[],
  closed = false,
): number {
  let minimum = Number.POSITIVE_INFINITY
  const edgeCount = closed ? vertices.length : vertices.length - 1
  for (let index = 0; index < edgeCount; index += 1) {
    const start = vertices[index]!
    const end = closed ? vertices[(index + 1) % vertices.length]! : vertices[index + 1]!
    minimum = Math.min(minimum, distancePointToSegment(point, start, end))
  }
  return minimum
}

/** Расстояние до ближайшей границы карты; вне прямоугольника значение отрицательное. */
export function boundsClearance(bounds: MapBounds, point: Vec2): number {
  const minX = bounds.x
  const minY = bounds.y
  const maxX = bounds.x + bounds.width
  const maxY = bounds.y + bounds.height
  return Math.min(point.x - minX, maxX - point.x, point.y - minY, maxY - point.y)
}

/** Точка находится строго внутри прямоугольника с заданным запасом до границ. */
export function isPointInsideBounds(
  bounds: MapBounds,
  point: Vec2,
  clearance = 0,
): boolean {
  return isFinitePoint(point) && boundsClearance(bounds, point) > clearance
}
