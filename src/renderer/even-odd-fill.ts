import type { Vec2 } from '@/models/common'

export interface EvenOddTriangle {
  a: Vec2
  b: Vec2
  c: Vec2
}

interface PolygonEdge {
  start: Vec2
  end: Vec2
  minX: number
  maxX: number
}

interface ScanHit {
  edge: number
  y: number
}

function isFinitePoint(point: Vec2): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y)
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx
}

function edgeYAt(edge: PolygonEdge, x: number): number {
  const dx = edge.end.x - edge.start.x
  if (dx === 0) return edge.start.y
  const t = (x - edge.start.x) / dx
  return edge.start.y + (edge.end.y - edge.start.y) * t
}

function edgeContainsX(edge: PolygonEdge, x: number): boolean {
  return x > edge.minX && x < edge.maxX
}

function buildEdges(vertices: readonly Vec2[]): PolygonEdge[] {
  const edges: PolygonEdge[] = []
  if (vertices.length < 3) return edges

  for (let index = 0; index < vertices.length; index += 1) {
    const start = vertices[index]!
    const end = vertices[(index + 1) % vertices.length]!
    if (!isFinitePoint(start) || !isFinitePoint(end)) continue
    if (start.x === end.x && start.y === end.y) continue
    const minX = Math.min(start.x, end.x)
    const maxX = Math.max(start.x, end.x)
    if (minX === maxX) continue
    edges.push({ start, end, minX, maxX })
  }

  return edges
}

function collectEventX(vertices: readonly Vec2[], edges: readonly PolygonEdge[]): number[] {
  const values: number[] = []
  let maxAbsX = 0
  for (const vertex of vertices) {
    if (!isFinitePoint(vertex)) continue
    maxAbsX = Math.max(maxAbsX, Math.abs(vertex.x))
    values.push(vertex.x)
  }

  const lengthScaleTolerance = 1e-12

  for (let firstIndex = 0; firstIndex < edges.length; firstIndex += 1) {
    const first = edges[firstIndex]!
    const rx = first.end.x - first.start.x
    const ry = first.end.y - first.start.y
    const firstLength = Math.hypot(rx, ry)
    for (let secondIndex = firstIndex + 1; secondIndex < edges.length; secondIndex += 1) {
      const second = edges[secondIndex]!
      const sx = second.end.x - second.start.x
      const sy = second.end.y - second.start.y
      const secondLength = Math.hypot(sx, sy)
      const denominator = cross(rx, ry, sx, sy)
      if (Math.abs(denominator) <= lengthScaleTolerance * firstLength * secondLength) {
        continue
      }

      const qpx = second.start.x - first.start.x
      const qpy = second.start.y - first.start.y
      const t = cross(qpx, qpy, sx, sy) / denominator
      const u = cross(qpx, qpy, rx, ry) / denominator
      const parameterTolerance = 1e-12
      if (
        t <= parameterTolerance ||
        t >= 1 - parameterTolerance ||
        u <= parameterTolerance ||
        u >= 1 - parameterTolerance
      ) {
        continue
      }

      const intersectionX = first.start.x + t * rx
      maxAbsX = Math.max(maxAbsX, Math.abs(intersectionX))
      values.push(intersectionX)
    }
  }

  values.sort((left, right) => left - right)
  // Допуск группировки X зависит только от X: иначе высота контура
  // (например, 2·10⁹ м) склеивает различимые границы по ширине.
  const tolerance = 1e-11 * Math.max(1, maxAbsX)
  const unique: number[] = []
  for (const value of values) {
    const previous = unique[unique.length - 1]
    if (previous !== undefined && Math.abs(value - previous) <= tolerance) continue
    unique.push(value)
  }
  return unique
}

function pushTriangle(
  triangles: EvenOddTriangle[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): void {
  const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  if (!Number.isFinite(area2) || Math.abs(area2) <= 1e-18) return
  triangles.push({
    a: { x: ax, y: ay },
    b: { x: bx, y: by },
    c: { x: cx, y: cy },
  })
}

/**
 * Разбивает замкнутый контур на треугольники, покрывающие ровно его
 * внутренность по правилу even-odd. Контур может самопересекаться,
 * содержать касания и несколько независимых заполненных областей.
 *
 * Координаты вершин должны быть уже приведены к локальному началу
 * сцены, чтобы не терять точность в Float32 внутри PixiJS.
 */
export function tessellateEvenOddPolygon(
  vertices: readonly Vec2[],
): EvenOddTriangle[] {
  if (vertices.length < 3) return []
  if (!vertices.every(isFinitePoint)) return []

  const edges = buildEdges(vertices)
  if (edges.length < 2) return []

  const eventX = collectEventX(vertices, edges)
  if (eventX.length < 2) return []

  const triangles: EvenOddTriangle[] = []
  const hits: ScanHit[] = []

  for (let eventIndex = 0; eventIndex < eventX.length - 1; eventIndex += 1) {
    const leftX = eventX[eventIndex]!
    const rightX = eventX[eventIndex + 1]!
    const width = rightX - leftX
    if (!(width > 0)) continue

    const middleX = (leftX + rightX) / 2
    if (!(middleX > leftX && middleX < rightX)) continue

    hits.length = 0
    for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
      const edge = edges[edgeIndex]!
      if (!edgeContainsX(edge, middleX)) continue
      const y = edgeYAt(edge, middleX)
      if (!Number.isFinite(y)) continue
      hits.push({ edge: edgeIndex, y })
    }
    hits.sort((left, right) => left.y - right.y)
    if (hits.length < 2) continue

    const pairCount = Math.floor(hits.length / 2)
    for (let pairIndex = 0; pairIndex < pairCount; pairIndex += 1) {
      const lower = hits[pairIndex * 2]!
      const upper = hits[pairIndex * 2 + 1]!
      if (upper.y <= lower.y) continue
      const lowerEdge = edges[lower.edge]!
      const upperEdge = edges[upper.edge]!

      const lowerLeft = edgeYAt(lowerEdge, leftX)
      const lowerRight = edgeYAt(lowerEdge, rightX)
      const upperLeftRaw = edgeYAt(upperEdge, leftX)
      const upperRightRaw = edgeYAt(upperEdge, rightX)
      const upperLeft = Math.max(lowerLeft, upperLeftRaw)
      const upperRight = Math.max(lowerRight, upperRightRaw)

      const hasLeft = upperLeft > lowerLeft
      const hasRight = upperRight > lowerRight
      if (!hasLeft && !hasRight) continue

      // Четырёхугольник трапеции разбивается на два треугольника.
      pushTriangle(
        triangles,
        leftX,
        lowerLeft,
        rightX,
        lowerRight,
        rightX,
        upperRight,
      )
      pushTriangle(
        triangles,
        leftX,
        lowerLeft,
        rightX,
        upperRight,
        leftX,
        upperLeft,
      )
    }
  }

  return triangles
}
