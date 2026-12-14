import type { Vec2 } from '@/models/common'
import type { MapBounds } from '@/models/map'

/** Допуск геометрических вычислений в метрах. */
export const GEOMETRY_EPSILON = 1e-9

export function isFinitePoint(point: Vec2): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y)
}

const exactDoubleBuffer = new ArrayBuffer(8)
const exactDoubleView = new DataView(exactDoubleBuffer)

interface ExactDouble {
  mantissa: bigint
  exponent: number
}

function decomposeDouble(value: number): ExactDouble {
  exactDoubleView.setFloat64(0, value, false)
  const bits = exactDoubleView.getBigUint64(0, false)
  const sign = bits >> 63n ? -1n : 1n
  const exponentBits = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & ((1n << 52n) - 1n)
  if (exponentBits === 0) {
    return { mantissa: sign * fraction, exponent: -1074 }
  }
  return {
    mantissa: sign * (fraction | (1n << 52n)),
    exponent: exponentBits - 1023 - 52,
  }
}

function exactOrientationSign(a: Vec2, b: Vec2, c: Vec2): number {
  const values = [a.x, a.y, b.x, b.y, c.x, c.y].map(decomposeDouble)
  let minimumExponent = values[0]!.exponent
  for (const value of values) {
    if (value.exponent < minimumExponent) minimumExponent = value.exponent
  }
  const scaled = values.map(
    (value) => value.mantissa << BigInt(value.exponent - minimumExponent),
  )
  const [ax, ay, bx, by, cx, cy] = scaled as [
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
  ]
  const determinant = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  if (determinant > 0n) return 1
  if (determinant < 0n) return -1
  return 0
}

/** Знак ориентира (b − a) × (c − a); при близкой к нулю величине уточняется точно. */
export function orientationSign(a: Vec2, b: Vec2, c: Vec2): number {
  if (!isFinitePoint(a) || !isFinitePoint(b) || !isFinitePoint(c)) {
    return Number.NaN
  }
  const dx1 = b.x - a.x
  const dy1 = b.y - a.y
  const dx2 = c.x - a.x
  const dy2 = c.y - a.y
  const first = dx1 * dy2
  const second = dy1 * dx2
  const determinant = first - second
  const magnitude =
    (Math.abs(b.x) + Math.abs(a.x)) * (Math.abs(c.y) + Math.abs(a.y)) +
    (Math.abs(b.y) + Math.abs(a.y)) * (Math.abs(c.x) + Math.abs(a.x))
  if (
    Number.isFinite(determinant) &&
    Number.isFinite(magnitude) &&
    Math.abs(determinant) > 1e-14 * magnitude
  ) {
    return determinant > 0 ? 1 : -1
  }
  return exactOrientationSign(a, b, c)
}

export function distanceBetweenPoints(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function distancePointToSegment(point: Vec2, start: Vec2, end: Vec2): number {
  if (!isFinitePoint(point) || !isFinitePoint(start) || !isFinitePoint(end)) {
    return Number.NaN
  }
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = Math.hypot(dx, dy)
  if (length === 0) {
    return distanceBetweenPoints(point, start)
  }

  const ux = dx / length
  const uy = dy / length
  const projection = (point.x - start.x) * ux + (point.y - start.y) * uy
  if (!Number.isFinite(projection)) return Number.NaN
  const distanceAlong = Math.max(0, Math.min(length, projection))
  const closestX = start.x + ux * distanceAlong
  const closestY = start.y + uy * distanceAlong
  if (!Number.isFinite(closestX) || !Number.isFinite(closestY)) return Number.NaN
  const result = Math.hypot(point.x - closestX, point.y - closestY)
  return Number.isFinite(result) ? result : Number.NaN
}

function pointInSegmentBounds(point: Vec2, start: Vec2, end: Vec2): boolean {
  return (
    point.x >= Math.min(start.x, end.x) &&
    point.x <= Math.max(start.x, end.x) &&
    point.y >= Math.min(start.y, end.y) &&
    point.y <= Math.max(start.y, end.y)
  )
}

export function segmentsIntersectExactly(
  aStart: Vec2,
  aEnd: Vec2,
  bStart: Vec2,
  bEnd: Vec2,
): boolean {
  if (
    !isFinitePoint(aStart) ||
    !isFinitePoint(aEnd) ||
    !isFinitePoint(bStart) ||
    !isFinitePoint(bEnd)
  ) {
    return false
  }
  if (
    Math.max(aStart.x, aEnd.x) < Math.min(bStart.x, bEnd.x) ||
    Math.max(bStart.x, bEnd.x) < Math.min(aStart.x, aEnd.x) ||
    Math.max(aStart.y, aEnd.y) < Math.min(bStart.y, bEnd.y) ||
    Math.max(bStart.y, bEnd.y) < Math.min(aStart.y, aEnd.y)
  ) {
    return false
  }

  const firstC = orientationSign(aStart, aEnd, bStart)
  const firstD = orientationSign(aStart, aEnd, bEnd)
  const secondA = orientationSign(bStart, bEnd, aStart)
  const secondB = orientationSign(bStart, bEnd, aEnd)

  if (firstC === 0 && pointInSegmentBounds(bStart, aStart, aEnd)) return true
  if (firstD === 0 && pointInSegmentBounds(bEnd, aStart, aEnd)) return true
  if (secondA === 0 && pointInSegmentBounds(aStart, bStart, bEnd)) return true
  if (secondB === 0 && pointInSegmentBounds(aEnd, bStart, bEnd)) return true

  return (
    ((firstC > 0 && firstD < 0) || (firstC < 0 && firstD > 0)) &&
    ((secondA > 0 && secondB < 0) || (secondA < 0 && secondB > 0))
  )
}

function endpointDistanceBetweenNonIntersectingSegments(
  aStart: Vec2,
  aEnd: Vec2,
  bStart: Vec2,
  bEnd: Vec2,
): number {
  return Math.min(
    distancePointToSegment(aStart, bStart, bEnd),
    distancePointToSegment(aEnd, bStart, bEnd),
    distancePointToSegment(bStart, aStart, aEnd),
    distancePointToSegment(bEnd, aStart, aEnd),
  )
}

export function distanceBetweenSegments(
  aStart: Vec2,
  aEnd: Vec2,
  bStart: Vec2,
  bEnd: Vec2,
): number {
  if (
    !isFinitePoint(aStart) ||
    !isFinitePoint(aEnd) ||
    !isFinitePoint(bStart) ||
    !isFinitePoint(bEnd)
  ) {
    return Number.NaN
  }
  if (segmentsIntersectExactly(aStart, aEnd, bStart, bEnd)) return 0
  const result = endpointDistanceBetweenNonIntersectingSegments(aStart, aEnd, bStart, bEnd)
  return Number.isFinite(result) ? result : Number.NaN
}

export function pointOnSegment(
  point: Vec2,
  start: Vec2,
  end: Vec2,
  tolerance = GEOMETRY_EPSILON,
): boolean {
  const distance = distancePointToSegment(point, start, end)
  return Number.isFinite(distance) && distance <= tolerance
}

export function segmentsIntersect(
  aStart: Vec2,
  aEnd: Vec2,
  bStart: Vec2,
  bEnd: Vec2,
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (segmentsIntersectExactly(aStart, aEnd, bStart, bEnd)) return true
  if (
    !isFinitePoint(aStart) ||
    !isFinitePoint(aEnd) ||
    !isFinitePoint(bStart) ||
    !isFinitePoint(bEnd)
  ) {
    return false
  }
  const distance = endpointDistanceBetweenNonIntersectingSegments(
    aStart,
    aEnd,
    bStart,
    bEnd,
  )
  return Number.isFinite(distance) && distance <= tolerance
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
