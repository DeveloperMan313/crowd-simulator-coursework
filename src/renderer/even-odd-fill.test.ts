import { describe, expect, it } from 'vitest'
import { distancePointToPolyline, isPointInFilledPolygon } from '@/engine/geometry'
import type { Vec2 } from '@/models/common'
import { tessellateEvenOddPolygon, type EvenOddTriangle } from './even-odd-fill'

function pointInTriangle(point: Vec2, triangle: EvenOddTriangle): boolean {
  const { a, b, c } = triangle
  const sign = (p1: Vec2, p2: Vec2, p3: Vec2) =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
  const d1 = sign(point, a, b)
  const d2 = sign(point, b, c)
  const d3 = sign(point, c, a)
  const hasNegative = d1 < -1e-12 || d2 < -1e-12 || d3 < -1e-12
  const hasPositive = d1 > 1e-12 || d2 > 1e-12 || d3 > 1e-12
  return !(hasNegative && hasPositive)
}

function coveredByTriangles(point: Vec2, triangles: readonly EvenOddTriangle[]): boolean {
  return triangles.some((triangle) => pointInTriangle(point, triangle))
}

const bowTie: Vec2[] = [
  { x: 12, y: 21 },
  { x: 38, y: 49 },
  { x: 12, y: 49 },
  { x: 38, y: 21 },
]

const star: Vec2[] = [0, 2, 4, 1, 3].map((step) => {
  const angle = -Math.PI / 2 + (step * 2 * Math.PI) / 5
  return { x: 68 + 21 * Math.cos(angle), y: 53 + 21 * Math.sin(angle) }
})

const control: Vec2[] = [
  { x: 12, y: 63 },
  { x: 38, y: 63 },
  { x: 38, y: 77 },
  { x: 12, y: 77 },
]

describe('even-odd тесселяция заполнения препятствий', () => {
  it('совпадает с геометрией движка для бантика, пентаграммы и контрольного прямоугольника', () => {
    const polygons = [
      { name: 'bow', vertices: bowTie, bounds: { minX: 10, maxX: 40, minY: 19, maxY: 51 } },
      { name: 'star', vertices: star, bounds: { minX: 44, maxX: 92, minY: 29, maxY: 77 } },
      { name: 'control', vertices: control, bounds: { minX: 10, maxX: 40, minY: 61, maxY: 79 } },
    ]

    for (const { name, vertices, bounds } of polygons) {
      const triangles = tessellateEvenOddPolygon(vertices)
      expect(triangles.length, name).toBeGreaterThan(0)

      let insideCount = 0
      let outsideCount = 0
      for (let x = bounds.minX; x <= bounds.maxX; x += 0.5) {
        for (let y = bounds.minY; y <= bounds.maxY; y += 0.5) {
          const point = { x, y }
          // Исключаем точки вблизи рёбер, где проверка границы зависит от допуска.
          if (distancePointToPolyline(point, vertices, true) < 0.15) continue
          const expected = isPointInFilledPolygon(point, vertices)
          const actual = coveredByTriangles(point, triangles)
          expect(actual, `${name} (${x}, ${y})`).toBe(expected)
          if (expected) insideCount += 1
          else outsideCount += 1
        }
      }
      expect(insideCount, name).toBeGreaterThan(20)
      expect(outsideCount, name).toBeGreaterThan(20)
    }
  })

  it('воспроизводит контрольные точки ревью для бантика и пентаграммы', () => {
    const bowTriangles = tessellateEvenOddPolygon(bowTie)
    for (const point of [
      { x: 25, y: 28 },
      { x: 25, y: 42 },
      { x: 25, y: 30 },
    ]) {
      expect(isPointInFilledPolygon(point, bowTie)).toBe(true)
      expect(coveredByTriangles(point, bowTriangles), JSON.stringify(point)).toBe(true)
    }
    for (const point of [
      { x: 15, y: 35 },
      { x: 35, y: 35 },
    ]) {
      expect(isPointInFilledPolygon(point, bowTie)).toBe(false)
      expect(coveredByTriangles(point, bowTriangles), JSON.stringify(point)).toBe(false)
    }

    const starTriangles = tessellateEvenOddPolygon(star)
    expect(isPointInFilledPolygon({ x: 68, y: 53 }, star)).toBe(false)
    expect(coveredByTriangles({ x: 68, y: 53 }, starTriangles)).toBe(false)
    expect(isPointInFilledPolygon({ x: 68, y: 42 }, star)).toBe(true)
    expect(coveredByTriangles({ x: 68, y: 42 }, starTriangles)).toBe(true)
  })

  it('обрабатывает вырожденные и некорректные контуры', () => {
    expect(tessellateEvenOddPolygon([])).toEqual([])
    expect(
      tessellateEvenOddPolygon([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ]),
    ).toEqual([])
    expect(
      tessellateEvenOddPolygon([
        { x: 0, y: 0 },
        { x: 1, y: Number.NaN },
        { x: 2, y: 0 },
      ]),
    ).toEqual([])
    expect(
      tessellateEvenOddPolygon([
        { x: 0, y: 0 },
        { x: 0, y: 5 },
        { x: 0, y: 10 },
      ]),
    ).toEqual([])
    expect(
      tessellateEvenOddPolygon([
        { x: 5, y: 5 },
        { x: 5, y: 5 },
        { x: 5, y: 5 },
      ]),
    ).toEqual([])
  })

  it('заливает длинный узкий прямоугольник независимо от высоты контура', () => {
    for (const height of [10, 2e9]) {
      const half = height / 2
      const vertices: Vec2[] = [
        { x: -0.003, y: -half },
        { x: 0.003, y: -half },
        { x: 0.003, y: half },
        { x: -0.003, y: half },
      ]
      const triangles = tessellateEvenOddPolygon(vertices)
      expect(triangles.length, `height ${height}`).toBeGreaterThan(0)
      expect(coveredByTriangles({ x: 0, y: 0 }, triangles), `center ${height}`).toBe(true)
      expect(coveredByTriangles({ x: 0.0035, y: 0 }, triangles), `outside ${height}`).toBe(false)
      expect(coveredByTriangles({ x: -0.0035, y: 0 }, triangles), `outside-left ${height}`).toBe(false)
      expect(isPointInFilledPolygon({ x: 0, y: 0 }, vertices)).toBe(true)

      const xs = triangles.flatMap((triangle) => [
        triangle.a.x,
        triangle.b.x,
        triangle.c.x,
      ])
      expect(Math.min(...xs)).toBeCloseTo(-0.003, 12)
      expect(Math.max(...xs)).toBeCloseTo(0.003, 12)
    }
  })

  it('сохраняет правильную заливку при локально смещённых координатах', () => {
    const offset = 1_000_000
    const shifted = bowTie.map((point) => ({ x: point.x + offset, y: point.y + offset }))
    const local = shifted.map((point) => ({ x: point.x - offset, y: point.y - offset }))
    const triangles = tessellateEvenOddPolygon(local)
    expect(coveredByTriangles({ x: 25, y: 28 }, triangles)).toBe(true)
    expect(coveredByTriangles({ x: 15, y: 35 }, triangles)).toBe(false)
  })
})
