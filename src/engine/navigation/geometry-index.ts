import type { Vec2 } from '@/models/common'
import type { MapBounds, MapEntity } from '@/models/map'
import {
  GEOMETRY_EPSILON,
  boundsClearance,
  distanceBetweenSegments,
  distancePointToSegment,
  getNormalizedPolygonSegments,
  isPointInFilledSegments,
  isSupportedBounds,
  isSupportedPoint,
  type GeometrySegment,
} from '@/engine/geometry'

interface ClosedPolygon {
  readonly segments: readonly GeometrySegment[]
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

export interface PointMeasurement {
  readonly allowed: boolean
  /** Расстояние до ближайшей непроходимой геометрии, ограниченное сверху margin. */
  readonly clearance: number
}

export interface NearestStraightFeature {
  readonly distance: number
  readonly normalX: number
  readonly normalY: number
}

const BUCKET_DILATION_SHARE = 5

function clampIndex(value: number, maximum: number): number {
  if (value < 0) return 0
  if (value > maximum) return maximum
  return value
}

function segmentBounds(segment: GeometrySegment): {
  minX: number
  minY: number
  maxX: number
  maxY: number
} {
  return {
    minX: Math.min(segment.start.x, segment.end.x),
    minY: Math.min(segment.start.y, segment.end.y),
    maxX: Math.max(segment.start.x, segment.end.x),
    maxY: Math.max(segment.start.y, segment.end.y),
  }
}

function clipSegmentToRectangle(
  from: Vec2,
  to: Vec2,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): [Vec2, Vec2] | null {
  const dx = to.x - from.x
  const dy = to.y - from.y
  let t0 = 0
  let t1 = 1
  const checks: readonly [number, number][] = [
    [-dx, from.x - minX],
    [dx, maxX - from.x],
    [-dy, from.y - minY],
    [dy, maxY - from.y],
  ]
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null
      continue
    }
    const t = q / p
    if (p < 0) {
      if (t > t1) return null
      if (t > t0) t0 = t
    } else {
      if (t < t0) return null
      if (t < t1) t1 = t
    }
  }
  if (t0 > t1) return null
  const startX = from.x + dx * t0
  const startY = from.y + dy * t0
  const endX = from.x + dx * t1
  const endY = from.y + dy * t1
  if (![startX, startY, endX, endY].every(Number.isFinite)) return null
  return [
    { x: startX, y: startY },
    { x: endX, y: endY },
  ]
}

/**
 * Пространственный индекс сегментов препятствий и закрытых контуров.
 * Использует публичные примитивы геометрии и ускоряет локальные проверки
 * без полного перебора препятствий.
 */
export class PreparedNavigationGeometry {
  readonly bounds: MapBounds
  readonly radiusM: number
  readonly marginM: number
  readonly bucketSizeM: number
  readonly segmentCount: number
  readonly segmentStartX: Float64Array
  readonly segmentStartY: Float64Array
  readonly segmentEndX: Float64Array
  readonly segmentEndY: Float64Array
  readonly segmentMinX: Float64Array
  readonly segmentMinY: Float64Array
  readonly segmentMaxX: Float64Array
  readonly segmentMaxY: Float64Array
  private readonly closedPolygons: readonly ClosedPolygon[]
  private readonly bucketColumns: number
  private readonly bucketRows: number
  private readonly buckets: Map<number, number[]>
  private readonly seen: Int32Array
  private stamp = 0

  constructor(
    map: MapEntity,
    radiusM: number,
    marginM: number,
    cellSizeM: number,
  ) {
    if (!isSupportedBounds(map.bounds)) {
      throw new RangeError('Границы карты должны быть конечными и положительными')
    }
    this.bounds = map.bounds
    this.radiusM = radiusM
    this.marginM = marginM
    this.bucketSizeM = Math.max(cellSizeM * BUCKET_DILATION_SHARE, 0.5)
    this.bucketColumns = Math.max(
      1,
      Math.ceil(map.bounds.width / this.bucketSizeM),
    )
    this.bucketRows = Math.max(
      1,
      Math.ceil(map.bounds.height / this.bucketSizeM),
    )

    const segments: GeometrySegment[] = []
    const closedPolygons: ClosedPolygon[] = []
    for (const obstacle of map.obstacles) {
      if (!obstacle.vertices.every(isSupportedPoint)) {
        throw new RangeError(
          'Координаты вершин препятствия должны быть конечными и поддерживаемыми',
        )
      }
      if (obstacle.closed) {
        if (obstacle.vertices.length < 3) continue
        const normalized = getNormalizedPolygonSegments(obstacle.vertices)
        if (normalized.length === 0) continue
        let minX = Number.POSITIVE_INFINITY
        let minY = Number.POSITIVE_INFINITY
        let maxX = Number.NEGATIVE_INFINITY
        let maxY = Number.NEGATIVE_INFINITY
        for (const segment of normalized) {
          segments.push(segment)
          const box = segmentBounds(segment)
          if (box.minX < minX) minX = box.minX
          if (box.minY < minY) minY = box.minY
          if (box.maxX > maxX) maxX = box.maxX
          if (box.maxY > maxY) maxY = box.maxY
        }
        closedPolygons.push({
          segments: normalized,
          minX,
          minY,
          maxX,
          maxY,
        })
      } else {
        for (let index = 0; index < obstacle.vertices.length - 1; index += 1) {
          const start = obstacle.vertices[index]!
          const end = obstacle.vertices[index + 1]!
          segments.push({
            start: { x: start.x, y: start.y },
            end: { x: end.x, y: end.y },
          })
        }
      }
    }

    this.closedPolygons = closedPolygons
    this.segmentCount = segments.length
    const sx = new Float64Array(this.segmentCount)
    const sy = new Float64Array(this.segmentCount)
    const ex = new Float64Array(this.segmentCount)
    const ey = new Float64Array(this.segmentCount)
    const minX = new Float64Array(this.segmentCount)
    const minY = new Float64Array(this.segmentCount)
    const maxX = new Float64Array(this.segmentCount)
    const maxY = new Float64Array(this.segmentCount)
    this.segmentStartX = sx
    this.segmentStartY = sy
    this.segmentEndX = ex
    this.segmentEndY = ey
    this.segmentMinX = minX
    this.segmentMinY = minY
    this.segmentMaxX = maxX
    this.segmentMaxY = maxY
    this.buckets = new Map()
    this.seen = new Int32Array(this.segmentCount)

    const expansion = marginM + GEOMETRY_EPSILON
    const maxBucketExpansion = Math.max(this.bucketColumns, this.bucketRows)
    const rawBucketExpansion = Math.ceil(expansion / this.bucketSizeM) + 1
    const bucketExpansion = Number.isFinite(rawBucketExpansion)
      ? Math.min(rawBucketExpansion, maxBucketExpansion)
      : maxBucketExpansion
    const clipMinX = map.bounds.x - expansion
    const clipMinY = map.bounds.y - expansion
    const clipMaxX = map.bounds.x + map.bounds.width + expansion
    const clipMaxY = map.bounds.y + map.bounds.height + expansion

    const insertBuckets = (
      lineBuckets: readonly [number, number][],
      segmentIndex: number,
    ): void => {
      const keys = new Set<number>()
      for (const [lineCol, lineRow] of lineBuckets) {
        const minRow = Math.max(0, lineRow - bucketExpansion)
        const maxRow = Math.min(this.bucketRows - 1, lineRow + bucketExpansion)
        const minCol = Math.max(0, lineCol - bucketExpansion)
        const maxCol = Math.min(this.bucketColumns - 1, lineCol + bucketExpansion)
        for (let row = minRow; row <= maxRow; row += 1) {
          for (let col = minCol; col <= maxCol; col += 1) {
            keys.add(row * this.bucketColumns + col)
          }
        }
      }
      for (const key of keys) {
        const list = this.buckets.get(key)
        if (list) list.push(segmentIndex)
        else this.buckets.set(key, [segmentIndex])
      }
    }

    for (let index = 0; index < this.segmentCount; index += 1) {
      const segment = segments[index]!
      sx[index] = segment.start.x
      sy[index] = segment.start.y
      ex[index] = segment.end.x
      ey[index] = segment.end.y
      const box = segmentBounds(segment)
      minX[index] = box.minX
      minY[index] = box.minY
      maxX[index] = box.maxX
      maxY[index] = box.maxY

      if (
        box.maxX < clipMinX ||
        box.minX > clipMaxX ||
        box.maxY < clipMinY ||
        box.minY > clipMaxY
      ) {
        continue
      }
      const clipped = clipSegmentToRectangle(
        segment.start,
        segment.end,
        clipMinX,
        clipMinY,
        clipMaxX,
        clipMaxY,
      )
      if (!clipped) continue
      const lineBuckets = this.collectLineBuckets(clipped[0], clipped[1])
      insertBuckets(lineBuckets, index)
    }
  }

  private lineBucketColumn(x: number): number {
    return Math.floor((x - this.bounds.x) / this.bucketSizeM)
  }

  private lineBucketRow(y: number): number {
    return Math.floor((y - this.bounds.y) / this.bucketSizeM)
  }

  private bucketKeyForPoint(x: number, y: number): number | null {
    if (
      x < this.bounds.x ||
      x > this.bounds.x + this.bounds.width ||
      y < this.bounds.y ||
      y > this.bounds.y + this.bounds.height
    ) {
      return null
    }
    const col = clampIndex(
      this.lineBucketColumn(x),
      this.bucketColumns - 1,
    )
    const row = clampIndex(this.lineBucketRow(y), this.bucketRows - 1)
    return row * this.bucketColumns + col
  }

  private collectLineBuckets(
    from: Vec2,
    to: Vec2,
  ): [number, number][] {
    const scale = 1 / this.bucketSizeM
    const ux0 = (from.x - this.bounds.x) * scale
    const uy0 = (from.y - this.bounds.y) * scale
    const ux1 = (to.x - this.bounds.x) * scale
    const uy1 = (to.y - this.bounds.y) * scale
    let col = Math.floor(ux0)
    let row = Math.floor(uy0)
    const endCol = Math.floor(ux1)
    const endRow = Math.floor(uy1)
    const result: [number, number][] = [[col, row]]
    if (col === endCol && row === endRow) return result

    const dx = ux1 - ux0
    const dy = uy1 - uy0
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0
    const tDeltaX = dx === 0 ? Number.POSITIVE_INFINITY : Math.abs(1 / dx)
    const tDeltaY = dy === 0 ? Number.POSITIVE_INFINITY : Math.abs(1 / dy)
    const nextBoundaryX = stepX > 0 ? col + 1 : col
    const nextBoundaryY = stepY > 0 ? row + 1 : row
    let tMaxX =
      dx === 0 ? Number.POSITIVE_INFINITY : (nextBoundaryX - ux0) / dx
    let tMaxY =
      dy === 0 ? Number.POSITIVE_INFINITY : (nextBoundaryY - uy0) / dy

    const maximumSteps = Math.abs(endCol - col) + Math.abs(endRow - row) + 4
    for (let steps = 0; steps < maximumSteps; steps += 1) {
      if (col === endCol && row === endRow) break
      if (tMaxX < tMaxY) {
        col += stepX
        tMaxX += tDeltaX
        result.push([col, row])
      } else if (tMaxY < tMaxX) {
        row += stepY
        tMaxY += tDeltaY
        result.push([col, row])
      } else {
        if (stepX !== 0) result.push([col + stepX, row])
        if (stepY !== 0) result.push([col, row + stepY])
        col += stepX
        row += stepY
        tMaxX += tDeltaX
        tMaxY += tDeltaY
        result.push([col, row])
      }
    }
    return result
  }

  private nextStamp(): number {
    this.stamp += 1
    if (this.stamp >= 0x7fffffff) {
      this.seen.fill(0)
      this.stamp = 1
    }
    return this.stamp
  }

  private pointInsideClosedPolygon(
    x: number,
    y: number,
    point: Vec2,
  ): boolean {
    for (const polygon of this.closedPolygons) {
      if (
        x < polygon.minX - GEOMETRY_EPSILON ||
        x > polygon.maxX + GEOMETRY_EPSILON ||
        y < polygon.minY - GEOMETRY_EPSILON ||
        y > polygon.maxY + GEOMETRY_EPSILON
      ) {
        continue
      }
      if (isPointInFilledSegments(point, polygon.segments, GEOMETRY_EPSILON)) {
        return true
      }
    }
    return false
  }

  measurePoint(point: Vec2, radius: number): PointMeasurement {
    if (
      !isSupportedPoint(point) ||
      !Number.isFinite(radius) ||
      radius < 0
    ) {
      return { allowed: false, clearance: 0 }
    }
    const boundaryClearance = boundsClearance(this.bounds, point)
    if (!Number.isFinite(boundaryClearance)) {
      return { allowed: false, clearance: 0 }
    }
    if (boundaryClearance <= radius + GEOMETRY_EPSILON) {
      return { allowed: false, clearance: 0 }
    }
    if (this.pointInsideClosedPolygon(point.x, point.y, point)) {
      return { allowed: false, clearance: 0 }
    }

    let nearest = Number.POSITIVE_INFINITY
    const key = this.bucketKeyForPoint(point.x, point.y)
    if (key !== null && this.segmentCount > 0) {
      const list = this.buckets.get(key)
      if (list) {
        for (const segmentIndex of list) {
          const distance = distancePointToSegment(
            point,
            { x: this.segmentStartX[segmentIndex]!, y: this.segmentStartY[segmentIndex]! },
            { x: this.segmentEndX[segmentIndex]!, y: this.segmentEndY[segmentIndex]! },
          )
          if (!Number.isFinite(distance)) {
            return { allowed: false, clearance: 0 }
          }
          if (distance < nearest) nearest = distance
        }
      }
    }
    if (nearest <= radius + GEOMETRY_EPSILON) {
      return { allowed: false, clearance: 0 }
    }
    const obstacleClearance =
      nearest === Number.POSITIVE_INFINITY ? this.marginM : nearest
    const clearance = Math.min(
      boundaryClearance,
      obstacleClearance,
      this.marginM,
    )
    return {
      allowed: clearance > radius + GEOMETRY_EPSILON,
      clearance,
    }
  }

  /**
   * Ближайший одиночный прямой участок границы или препятствия и единичная
   * нормаль от него к точке. Возвращает null при неоднозначности/касании.
   */
  nearestStraightFeature(point: Vec2): NearestStraightFeature | null {
    if (!isSupportedPoint(point)) return null
    const boundary = boundsClearance(this.bounds, point)
    if (!Number.isFinite(boundary) || boundary < 0) return null
    if (
      this.pointInsideClosedPolygon(point.x, point.y, point)
    ) {
      return null
    }
    const left = point.x - this.bounds.x
    const right = this.bounds.x + this.bounds.width - point.x
    const bottom = point.y - this.bounds.y
    const top = this.bounds.y + this.bounds.height - point.y
    const sideTolerance = 1e-9 * Math.max(1, Math.abs(boundary))
    let boundaryNormalX = 0
    let boundaryNormalY = 0
    let boundarySides = 0
    if (Math.abs(left - boundary) <= sideTolerance) {
      boundaryNormalX += 1
      boundarySides += 1
    }
    if (Math.abs(right - boundary) <= sideTolerance) {
      boundaryNormalX -= 1
      boundarySides += 1
    }
    if (Math.abs(bottom - boundary) <= sideTolerance) {
      boundaryNormalY += 1
      boundarySides += 1
    }
    if (Math.abs(top - boundary) <= sideTolerance) {
      boundaryNormalY -= 1
      boundarySides += 1
    }
    if (boundarySides !== 1) return null

    let nearestObstacle = Number.POSITIVE_INFINITY
    let obstacleNormalX = 0
    let obstacleNormalY = 0
    let obstacleTie = false
    const key = this.bucketKeyForPoint(point.x, point.y)
    if (key !== null && this.segmentCount > 0) {
      const list = this.buckets.get(key)
      if (list) {
        for (const segmentIndex of list) {
          const startX = this.segmentStartX[segmentIndex]!
          const startY = this.segmentStartY[segmentIndex]!
          const endX = this.segmentEndX[segmentIndex]!
          const endY = this.segmentEndY[segmentIndex]!
          const dx = endX - startX
          const dy = endY - startY
          const lengthSquared = dx * dx + dy * dy
          let closestX: number
          let closestY: number
          if (lengthSquared === 0) {
            closestX = startX
            closestY = startY
          } else {
            const projection =
              ((point.x - startX) * dx + (point.y - startY) * dy) /
              lengthSquared
            const clamped = Math.max(0, Math.min(1, projection))
            closestX = startX + dx * clamped
            closestY = startY + dy * clamped
          }
          const offsetX = point.x - closestX
          const offsetY = point.y - closestY
          const distance = Math.hypot(offsetX, offsetY)
          if (!Number.isFinite(distance)) return null
          const tieTolerance = 1e-9 * Math.max(1, distance)
          if (distance < nearestObstacle - tieTolerance) {
            nearestObstacle = distance
            obstacleNormalX = distance > 0 ? offsetX / distance : 0
            obstacleNormalY = distance > 0 ? offsetY / distance : 0
            obstacleTie = false
          } else if (
            Math.abs(distance - nearestObstacle) <= tieTolerance
          ) {
            obstacleTie = true
          }
        }
      }
    }
    if (nearestObstacle === 0) return null
    const featureTolerance =
      1e-9 * Math.max(1, boundary, nearestObstacle === Number.POSITIVE_INFINITY ? 0 : nearestObstacle)
    if (obstacleTie) return null
    if (nearestObstacle < boundary - featureTolerance) {
      if (nearestObstacle === Number.POSITIVE_INFINITY) return null
      return {
        distance: nearestObstacle,
        normalX: obstacleNormalX,
        normalY: obstacleNormalY,
      }
    }
    if (boundary < nearestObstacle - featureTolerance) {
      return {
        distance: boundary,
        normalX: boundaryNormalX,
        normalY: boundaryNormalY,
      }
    }
    return null
  }

  pointAllowed(point: Vec2, radius: number): boolean {
    return this.measurePoint(point, radius).allowed
  }

  isSegmentClear(
    from: Vec2,
    to: Vec2,
    radius: number,
  ): boolean {
    if (
      !isSupportedPoint(from) ||
      !isSupportedPoint(to) ||
      !Number.isFinite(radius) ||
      radius < 0
    ) {
      return false
    }
    if (this.segmentCount === 0) return true
    const contactDistance = radius + GEOMETRY_EPSILON
    const queryMinX = Math.min(from.x, to.x) - contactDistance
    const queryMaxX = Math.max(from.x, to.x) + contactDistance
    const queryMinY = Math.min(from.y, to.y) - contactDistance
    const queryMaxY = Math.max(from.y, to.y) + contactDistance
    const stamp = this.nextStamp()
    const lineBuckets = this.collectLineBuckets(from, to)
    for (const [col, row] of lineBuckets) {
      if (col < 0 || col >= this.bucketColumns) continue
      if (row < 0 || row >= this.bucketRows) continue
      const list = this.buckets.get(row * this.bucketColumns + col)
      if (!list) continue
      for (const segmentIndex of list) {
        if (this.seen[segmentIndex] === stamp) continue
        this.seen[segmentIndex] = stamp
        if (
          this.segmentMaxX[segmentIndex]! < queryMinX ||
          this.segmentMinX[segmentIndex]! > queryMaxX ||
          this.segmentMaxY[segmentIndex]! < queryMinY ||
          this.segmentMinY[segmentIndex]! > queryMaxY
        ) {
          continue
        }
        const distance = distanceBetweenSegments(
          from,
          to,
          {
            x: this.segmentStartX[segmentIndex]!,
            y: this.segmentStartY[segmentIndex]!,
          },
          {
            x: this.segmentEndX[segmentIndex]!,
            y: this.segmentEndY[segmentIndex]!,
          },
        )
        if (!Number.isFinite(distance) || distance <= contactDistance) {
          return false
        }
      }
    }
    return true
  }
}
