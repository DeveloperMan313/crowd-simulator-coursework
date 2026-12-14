import type { Vec2 } from '@/models/common'
import type { MapBounds } from '@/models/map'

/** Допуск геометрических вычислений в метрах. */
export const GEOMETRY_EPSILON = 1e-9

/** Максимальная поддерживаемая абсолютная координата, м. */
export const MAX_SUPPORTED_COORDINATE = 1e100

export function isSupportedNumber(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= MAX_SUPPORTED_COORDINATE
}

export function isFinitePoint(point: Vec2): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y)
}

export function isSupportedPoint(point: Vec2): boolean {
  return isSupportedNumber(point.x) && isSupportedNumber(point.y)
}

export function isSupportedBounds(bounds: MapBounds): boolean {
  if (
    !isSupportedNumber(bounds.x) ||
    !isSupportedNumber(bounds.y) ||
    !isSupportedNumber(bounds.width) ||
    !isSupportedNumber(bounds.height) ||
    !(bounds.width > 0) ||
    !(bounds.height > 0)
  ) {
    return false
  }
  return (
    isSupportedNumber(bounds.x + bounds.width) &&
    isSupportedNumber(bounds.y + bounds.height)
  )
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
  if (!isSupportedPoint(a) || !isSupportedPoint(b) || !isSupportedPoint(c)) {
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
  if (!isSupportedPoint(a) || !isSupportedPoint(b)) return Number.NaN
  const result = Math.hypot(a.x - b.x, a.y - b.y)
  return Number.isFinite(result) ? result : Number.NaN
}

export function distancePointToSegment(point: Vec2, start: Vec2, end: Vec2): number {
  if (!isSupportedPoint(point) || !isSupportedPoint(start) || !isSupportedPoint(end)) {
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
    !isSupportedPoint(aStart) ||
    !isSupportedPoint(aEnd) ||
    !isSupportedPoint(bStart) ||
    !isSupportedPoint(bEnd)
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
    !isSupportedPoint(aStart) ||
    !isSupportedPoint(aEnd) ||
    !isSupportedPoint(bStart) ||
    !isSupportedPoint(bEnd)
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
  if (
    !Number.isFinite(tolerance) ||
    tolerance < 0 ||
    !isSupportedPoint(aStart) ||
    !isSupportedPoint(aEnd) ||
    !isSupportedPoint(bStart) ||
    !isSupportedPoint(bEnd)
  ) {
    return false
  }
  if (segmentsIntersectExactly(aStart, aEnd, bStart, bEnd)) return true
  const distance = endpointDistanceBetweenNonIntersectingSegments(
    aStart,
    aEnd,
    bStart,
    bEnd,
  )
  return Number.isFinite(distance) && distance <= tolerance
}

export interface GeometrySegment {
  start: Vec2
  end: Vec2
}

interface PreparedClosedPolygon {
  snapshot: number[]
  segments: GeometrySegment[]
}

const closedPolygonCache = new WeakMap<readonly Vec2[], PreparedClosedPolygon>()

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

type DominantAxis = 'x' | 'y'

interface EdgeSplit {
  coordinate: number
  point: Vec2
}

interface EdgeInterval {
  start: number
  end: number
  index: number
}

interface NormalizedEdgeState {
  segment: GeometrySegment
  axis: DominantAxis
  low: number
  high: number
  splits: EdgeSplit[]
  intervals: EdgeInterval[]
}

function clonePoint(point: Vec2): Vec2 {
  return { x: point.x, y: point.y }
}

function rawClosedEdges(vertices: readonly Vec2[]): GeometrySegment[] {
  const edges: GeometrySegment[] = []
  if (vertices.length < 2 || !vertices.every(isSupportedPoint)) return edges
  for (let index = 0; index < vertices.length; index += 1) {
    const start = vertices[index]!
    const end = vertices[(index + 1) % vertices.length]!
    if (start.x === end.x && start.y === end.y) continue
    edges.push({ start: clonePoint(start), end: clonePoint(end) })
  }
  return edges
}

function dominantAxis(segment: GeometrySegment): DominantAxis {
  return Math.abs(segment.end.x - segment.start.x) >=
    Math.abs(segment.end.y - segment.start.y)
    ? 'x'
    : 'y'
}

function axisCoordinate(point: Vec2, axis: DominantAxis): number {
  return axis === 'x' ? point.x : point.y
}

function samePoint(first: Vec2, second: Vec2): boolean {
  return first.x === second.x && first.y === second.y
}

function addEdgeSplit(edge: NormalizedEdgeState, point: Vec2): void {
  if (samePoint(point, edge.segment.start) || samePoint(point, edge.segment.end)) {
    return
  }
  const coordinate = axisCoordinate(point, edge.axis)
  if (!Number.isFinite(coordinate)) return
  if (coordinate <= edge.low || coordinate >= edge.high) return
  edge.splits.push({ coordinate, point: clonePoint(point) })
}

function normalizeClosedEdges(edges: readonly GeometrySegment[]): GeometrySegment[] {
  const states: NormalizedEdgeState[] = []

  for (const segment of edges) {
    const axis = dominantAxis(segment)
    const startCoordinate = axisCoordinate(segment.start, axis)
    const endCoordinate = axisCoordinate(segment.end, axis)
    if (!Number.isFinite(startCoordinate) || !Number.isFinite(endCoordinate)) continue
    if (startCoordinate === endCoordinate) continue
    const low = Math.min(startCoordinate, endCoordinate)
    const high = Math.max(startCoordinate, endCoordinate)
    const lowPoint = startCoordinate <= endCoordinate ? segment.start : segment.end
    const highPoint = startCoordinate <= endCoordinate ? segment.end : segment.start
    const stateIndex = states.length
    states.push({
      segment: { start: clonePoint(segment.start), end: clonePoint(segment.end) },
      axis,
      low,
      high,
      splits: [
        { coordinate: low, point: clonePoint(lowPoint) },
        { coordinate: high, point: clonePoint(highPoint) },
      ],
      intervals: [{ start: low, end: high, index: stateIndex }],
    })
  }

  for (let firstIndex = 0; firstIndex < states.length; firstIndex += 1) {
    const first = states[firstIndex]!
    for (let secondIndex = firstIndex + 1; secondIndex < states.length; secondIndex += 1) {
      const second = states[secondIndex]!
      if (
        orientationSign(first.segment.start, first.segment.end, second.segment.start) !== 0 ||
        orientationSign(first.segment.start, first.segment.end, second.segment.end) !== 0
      ) {
        continue
      }

      addEdgeSplit(first, second.segment.start)
      addEdgeSplit(first, second.segment.end)
      addEdgeSplit(second, first.segment.start)
      addEdgeSplit(second, first.segment.end)

      const secondOnFirstAxis = [
        axisCoordinate(second.segment.start, first.axis),
        axisCoordinate(second.segment.end, first.axis),
      ]
      const firstOverlapStart = Math.max(
        first.low,
        Math.min(...secondOnFirstAxis),
      )
      const firstOverlapEnd = Math.min(
        first.high,
        Math.max(...secondOnFirstAxis),
      )
      if (firstOverlapEnd > firstOverlapStart) {
        first.intervals.push({
          start: firstOverlapStart,
          end: firstOverlapEnd,
          index: secondIndex,
        })
      }

      const firstOnSecondAxis = [
        axisCoordinate(first.segment.start, second.axis),
        axisCoordinate(first.segment.end, second.axis),
      ]
      const secondOverlapStart = Math.max(
        second.low,
        Math.min(...firstOnSecondAxis),
      )
      const secondOverlapEnd = Math.min(
        second.high,
        Math.max(...firstOnSecondAxis),
      )
      if (secondOverlapEnd > secondOverlapStart) {
        second.intervals.push({
          start: secondOverlapStart,
          end: secondOverlapEnd,
          index: firstIndex,
        })
      }
    }
  }

  const effective: GeometrySegment[] = []
  for (let stateIndex = 0; stateIndex < states.length; stateIndex += 1) {
    const state = states[stateIndex]!
    state.splits.sort((left, right) => left.coordinate - right.coordinate)
    const uniqueSplits: EdgeSplit[] = []
    for (const split of state.splits) {
      const last = uniqueSplits[uniqueSplits.length - 1]
      if (
        last &&
        (samePoint(last.point, split.point) || split.coordinate <= last.coordinate)
      ) {
        continue
      }
      uniqueSplits.push(split)
    }

    for (let index = 0; index < uniqueSplits.length - 1; index += 1) {
      const startSplit = uniqueSplits[index]!
      const endSplit = uniqueSplits[index + 1]!
      if (endSplit.coordinate <= startSplit.coordinate) continue
      let coveringCount = 0
      let firstCoveringIndex = Number.POSITIVE_INFINITY
      for (const interval of state.intervals) {
        if (
          interval.start <= startSplit.coordinate &&
          interval.end >= endSplit.coordinate
        ) {
          coveringCount += 1
          if (interval.index < firstCoveringIndex) firstCoveringIndex = interval.index
        }
      }
      if (coveringCount % 2 === 0 || firstCoveringIndex !== stateIndex) continue
      effective.push({
        start: clonePoint(startSplit.point),
        end: clonePoint(endSplit.point),
      })
    }
  }

  return effective
}

/**
 * Возвращает границу заполненной even-odd области замкнутого контура.
 * Участки рёбер с чётным покрытием (отменённые правилом even-odd) не входят.
 */
export function getNormalizedPolygonSegments(
  vertices: readonly Vec2[],
): readonly GeometrySegment[] {
  const cached = closedPolygonCache.get(vertices)
  if (cached && matchesVerticesSnapshot(vertices, cached.snapshot)) {
    return cached.segments
  }
  const segments = normalizeClosedEdges(rawClosedEdges(vertices))
  closedPolygonCache.set(vertices, {
    snapshot: createVerticesSnapshot(vertices),
    segments,
  })
  return segments
}

export function isPointOnBoundarySegments(
  point: Vec2,
  segments: readonly GeometrySegment[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  for (const segment of segments) {
    if (pointOnSegment(point, segment.start, segment.end, tolerance)) return true
  }
  return false
}

function pointInEdgeParity(point: Vec2, start: Vec2, end: Vec2): boolean {
  if ((start.y > point.y) === (end.y > point.y)) return false
  const side = orientationSign(start, end, point)
  return (side > 0) === (end.y > start.y)
}

function pointInSegmentParity(point: Vec2, segment: GeometrySegment): boolean {
  return pointInEdgeParity(point, segment.start, segment.end)
}

export function isPointInFilledSegments(
  point: Vec2,
  segments: readonly GeometrySegment[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (
    !isSupportedPoint(point) ||
    !Number.isFinite(tolerance) ||
    segments.length === 0
  ) {
    return false
  }
  if (isPointOnBoundarySegments(point, segments, tolerance)) return true
  let inside = false
  for (const segment of segments) {
    if (pointInSegmentParity(point, segment)) inside = !inside
  }
  return inside
}

export function distancePointToSegments(
  point: Vec2,
  segments: readonly GeometrySegment[],
): number {
  let minimum = Number.POSITIVE_INFINITY
  for (const segment of segments) {
    const distance = distancePointToSegment(point, segment.start, segment.end)
    if (!Number.isFinite(distance)) return Number.NaN
    if (distance < minimum) minimum = distance
  }
  return minimum
}

export function isPointOnPolygonBoundary(
  point: Vec2,
  vertices: readonly Vec2[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (
    !isSupportedPoint(point) ||
    !Number.isFinite(tolerance) ||
    !vertices.every(isSupportedPoint)
  ) {
    return false
  }
  return isPointOnBoundarySegments(point, getNormalizedPolygonSegments(vertices), tolerance)
}

export function isPointOnPolyline(
  point: Vec2,
  vertices: readonly Vec2[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (
    !isSupportedPoint(point) ||
    !Number.isFinite(tolerance) ||
    !vertices.every(isSupportedPoint)
  ) {
    return false
  }
  for (let index = 0; index < vertices.length - 1; index += 1) {
    const start = vertices[index]!
    const end = vertices[index + 1]!
    if (pointOnSegment(point, start, end, tolerance)) return true
  }
  return false
}

/** Внутренность замкнутого контура по правилу even-odd; граница не входит. */
export function isPointInPolygon(
  point: Vec2,
  vertices: readonly Vec2[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (
    vertices.length < 3 ||
    !isSupportedPoint(point) ||
    !Number.isFinite(tolerance) ||
    !vertices.every(isSupportedPoint)
  ) {
    return false
  }
  const segments = getNormalizedPolygonSegments(vertices)
  if (segments.length === 0) return false
  if (isPointOnBoundarySegments(point, segments, tolerance)) return false
  let inside = false
  for (const segment of segments) {
    if (pointInSegmentParity(point, segment)) inside = !inside
  }
  return inside
}

/** Заполненная замкнутая область по правилу even-odd, включая границу. */
export function isPointInFilledPolygon(
  point: Vec2,
  vertices: readonly Vec2[],
  tolerance = GEOMETRY_EPSILON,
): boolean {
  if (
    vertices.length < 3 ||
    !isSupportedPoint(point) ||
    !Number.isFinite(tolerance) ||
    !vertices.every(isSupportedPoint)
  ) {
    return false
  }
  return isPointInFilledSegments(point, getNormalizedPolygonSegments(vertices), tolerance)
}

export function distancePointToPolyline(
  point: Vec2,
  vertices: readonly Vec2[],
  closed = false,
): number {
  if (!isSupportedPoint(point) || !vertices.every(isSupportedPoint)) return Number.NaN
  if (closed) {
    return distancePointToSegments(point, getNormalizedPolygonSegments(vertices))
  }
  let minimum = Number.POSITIVE_INFINITY
  for (let index = 0; index < vertices.length - 1; index += 1) {
    const start = vertices[index]!
    const end = vertices[index + 1]!
    const distance = distancePointToSegment(point, start, end)
    if (!Number.isFinite(distance)) return Number.NaN
    if (distance < minimum) minimum = distance
  }
  return minimum
}

function exactSum2(first: number, second: number): number {
  const value = second
  const sum = value + first
  const virtualSecond = sum - value
  const error = value - (sum - virtualSecond) + (first - virtualSecond)
  if (error === 0) return 0 + sum
  return (0 + sum) + error
}

function exactSum3(first: number, second: number, third: number): number {
  // Повторяет порядок точного суммирования прежнего exactSum без массивов.
  let value = second
  const sum1 = value + first
  const virtual1 = sum1 - value
  const error1 = value - (sum1 - virtual1) + (first - virtual1)
  if (error1 === 0) {
    value = third
    const sum2 = value + sum1
    const virtual2 = sum2 - value
    const error2 = value - (sum2 - virtual2) + (sum1 - virtual2)
    if (error2 === 0) return 0 + sum2
    return (0 + sum2) + error2
  }

  value = third
  const sumA = value + error1
  const virtualA = sumA - value
  const errorA = value - (sumA - virtualA) + (error1 - virtualA)

  const sumB = sumA + sum1
  const virtualB = sumB - sumA
  const errorB = sumA - (sumB - virtualB) + (sum1 - virtualB)

  let result = 0 + sumB
  if (errorB !== 0) result += errorB
  if (errorA !== 0) result += errorA
  return result
}

/** Расстояние до ближайшей границы карты; вне прямоугольника значение отрицательное. */
export function boundsClearance(bounds: MapBounds, point: Vec2): number {
  if (!isSupportedBounds(bounds) || !isSupportedPoint(point)) return Number.NaN
  const left = exactSum2(point.x, -bounds.x)
  const right = exactSum3(bounds.x, bounds.width, -point.x)
  const bottom = exactSum2(point.y, -bounds.y)
  const top = exactSum3(bounds.y, bounds.height, -point.y)
  const clearance = Math.min(left, right, bottom, top)
  return Number.isFinite(clearance) ? clearance : Number.NaN
}

/** Точка находится строго внутри прямоугольника с заданным запасом до границ. */
export function isPointInsideBounds(
  bounds: MapBounds,
  point: Vec2,
  clearance = 0,
): boolean {
  if (!Number.isFinite(clearance)) return false
  const value = boundsClearance(bounds, point)
  return Number.isFinite(value) && value > clearance
}
