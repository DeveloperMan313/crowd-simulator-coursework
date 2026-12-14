import { describe, expect, it } from 'vitest'
import type { Vec2 } from '@/models/common'
import { MapSchema, type MapEntity } from '@/models/map'
import {
  boundsClearance,
  checkPath,
  checkPointPlacement,
  checkPosition,
  distanceBetweenSegments,
  distancePointToSegment,
  getNormalizedPolygonSegments,
  isPathAllowed,
  isPointAllowed,
  isPointInFilledPolygon,
  isPointInPolygon,
  isPointOnPolyline,
  isPositionAllowed,
  segmentsIntersect,
  validateMapGeometry,
} from './index'

interface MapSpec {
  bounds?: { x: number; y: number; width: number; height: number }
  obstacles?: Array<{ id: string; name?: string; closed: boolean; vertices: Vec2[] }>
  points?: Array<{ id: string; name: string; position: Vec2 }>
}

function makeMap(spec: MapSpec = {}): MapEntity {
  return MapSchema.parse({
    id: 'geometry-map',
    name: 'Геометрическая карта',
    bounds: spec.bounds ?? { x: 0, y: 0, width: 30, height: 30 },
    obstacles: spec.obstacles ?? [],
    points: spec.points ?? [],
  })
}

describe('геометрические примитивы', () => {
  it('вычисляет расстояния от точки до отрезка и между отрезками', () => {
    expect(
      distancePointToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 }),
    ).toBeCloseTo(3)
    expect(
      distancePointToSegment({ x: -2, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }),
    ).toBeCloseTo(2)
    expect(
      distancePointToSegment({ x: 3, y: 4 }, { x: 1, y: 1 }, { x: 1, y: 1 }),
    ).toBeCloseTo(Math.hypot(2, 3))

    expect(
      distanceBetweenSegments({ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 5 }, { x: 5, y: 0 }),
    ).toBeCloseTo(0)
    expect(
      distanceBetweenSegments({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 4 }, { x: 10, y: 4 }),
    ).toBeCloseTo(4)
    expect(
      distanceBetweenSegments({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 15, y: 0 }),
    ).toBeCloseTo(0)
    expect(
      distanceBetweenSegments({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 3 }, { x: 10, y: 3 }),
    ).toBeCloseTo(Math.hypot(5, 3))
  })

  it('различает пересечение, касание и разнесённые отрезки', () => {
    expect(
      segmentsIntersect({ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 5 }, { x: 5, y: 0 }),
    ).toBe(true)
    expect(
      segmentsIntersect({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }),
    ).toBe(true)
    expect(
      segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 15, y: 0 }),
    ).toBe(true)
    expect(
      segmentsIntersect({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 1 }, { x: 5, y: 1 }),
    ).toBe(false)
    expect(
      segmentsIntersect({ x: 2, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 0 }),
    ).toBe(true)
  })

  it('устойчиво находит почти параллельное пересечение и симметричное расстояние', () => {
    const d = 2 ** -20
    const a = { x: 4, y: 10 + 6 * d }
    const b = { x: 24, y: 10 - 2 * d }
    const c = { x: 3, y: 10 }
    const e = { x: 25, y: 10 }

    expect(segmentsIntersect(a, b, c, e)).toBe(true)
    expect(segmentsIntersect(b, a, c, e)).toBe(true)
    expect(segmentsIntersect(a, b, e, c)).toBe(true)
    expect(distanceBetweenSegments(a, b, c, e)).toBe(0)
    expect(distanceBetweenSegments(b, a, c, e)).toBe(0)
    expect(distanceBetweenSegments(c, e, a, b)).toBe(0)

    const wallStart = { x: 6, y: 10 - 18 * 2 ** -21 }
    const wallEnd = { x: 24, y: 10 }
    const from = { x: 5, y: 10.25 }
    const to = { x: 25, y: 10.25 }
    const forward = distanceBetweenSegments(from, to, wallStart, wallEnd)
    const reverse = distanceBetweenSegments(to, from, wallStart, wallEnd)
    const swapped = distanceBetweenSegments(from, to, wallEnd, wallStart)
    expect(forward).toBeCloseTo(0.25, 12)
    expect(reverse).toBe(forward)
    expect(swapped).toBe(forward)
  })

  it('применяет правило even-odd к самопересекающемуся контуру', () => {
    const bowTie = [
      { x: 10, y: 10 },
      { x: 30, y: 30 },
      { x: 10, y: 30 },
      { x: 30, y: 10 },
    ]

    expect(isPointInFilledPolygon({ x: 20, y: 25 }, bowTie)).toBe(true)
    expect(isPointInFilledPolygon({ x: 20, y: 15 }, bowTie)).toBe(true)
    expect(isPointInFilledPolygon({ x: 15, y: 20 }, bowTie)).toBe(false)
    expect(isPointInPolygon({ x: 20, y: 30 }, bowTie)).toBe(false)
    expect(isPointInFilledPolygon({ x: 20, y: 30 }, bowTie)).toBe(true)
    expect(isPointInFilledPolygon({ x: 20, y: 20 }, bowTie)).toBe(true)

    const star = [0, 2, 4, 1, 3].map((step) => {
      const angle = -Math.PI / 2 + (step * 2 * Math.PI) / 5
      return { x: 50 + 10 * Math.cos(angle), y: 50 + 10 * Math.sin(angle) }
    })
    expect(isPointInFilledPolygon({ x: 50, y: 50 }, star)).toBe(false)
    expect(isPointInFilledPolygon({ x: 50, y: 45 }, star)).toBe(true)
    const tip = star[0]!
    const next = star[1]!
    expect(
      isPointOnPolyline({ x: tip.x, y: tip.y }, star) &&
        isPointInFilledPolygon({ x: (tip.x + next.x) / 2, y: (tip.y + next.y) / 2 }, star),
    ).toBe(true)
  })
})

describe('геометрия карты и допустимость точек', () => {
  const wall = {
    id: 'wall-1',
    name: 'Стена',
    closed: false,
    vertices: [
      { x: 5, y: 5 },
      { x: 10, y: 5 },
      { x: 10, y: 15 },
    ],
  }
  const obstacle = {
    id: 'obstacle-1',
    name: 'Колонна',
    closed: true,
    vertices: [
      { x: 20, y: 5 },
      { x: 25, y: 5 },
      { x: 25, y: 10 },
      { x: 20, y: 10 },
    ],
  }

  it('различает открытую стену нулевой толщины и заполненное препятствие', () => {
    const map = makeMap({ obstacles: [wall, obstacle] })

    expect(isPointAllowed(map, { x: 7.5, y: 10 })).toBe(true)
    expect(checkPointPlacement(map, { x: 5, y: 5 })).toMatchObject({
      allowed: false,
      reason: 'WALL',
      obstacleId: 'wall-1',
    })
    expect(checkPointPlacement(map, { x: 10, y: 12 }).reason).toBe('WALL')
    expect(checkPointPlacement(map, { x: 22.5, y: 7.5 })).toMatchObject({
      allowed: false,
      reason: 'OBSTACLE',
      obstacleId: 'obstacle-1',
    })
    expect(checkPointPlacement(map, { x: 22.5, y: 5 }).reason).toBe('OBSTACLE')
    expect(isPointAllowed(map, { x: 19.5, y: 7.5 })).toBe(true)
  })

  it('запрещает точки на границе карты и вне неё', () => {
    const map = makeMap({
      bounds: { x: 0, y: 0, width: 20, height: 20 },
    })

    expect(isPointAllowed(map, { x: 10, y: 10 })).toBe(true)
    expect(checkPointPlacement(map, { x: 0, y: 10 }).reason).toBe('MAP_BOUNDARY')
    expect(checkPointPlacement(map, { x: 20, y: 10 }).reason).toBe('MAP_BOUNDARY')
    expect(checkPointPlacement(map, { x: 10, y: 20 }).reason).toBe('MAP_BOUNDARY')
    expect(checkPointPlacement(map, { x: -0.1, y: 10 }).reason).toBe('OUTSIDE_BOUNDS')
    expect(checkPointPlacement(map, { x: 20.1, y: 10 }).reason).toBe('OUTSIDE_BOUNDS')
  })

  it('не отбрасывает пересечения, вложенность и самопересечения контуров', () => {
    const map = makeMap({
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      obstacles: [
        {
          id: 'outer',
          closed: true,
          vertices: [
            { x: 5, y: 5 },
            { x: 35, y: 5 },
            { x: 35, y: 35 },
            { x: 5, y: 35 },
          ],
        },
        {
          id: 'inner',
          closed: true,
          vertices: [
            { x: 15, y: 15 },
            { x: 25, y: 15 },
            { x: 25, y: 25 },
            { x: 15, y: 25 },
          ],
        },
        {
          id: 'overlap-a',
          closed: true,
          vertices: [
            { x: 45, y: 5 },
            { x: 65, y: 5 },
            { x: 65, y: 25 },
            { x: 45, y: 25 },
          ],
        },
        {
          id: 'overlap-b',
          closed: true,
          vertices: [
            { x: 55, y: 15 },
            { x: 75, y: 15 },
            { x: 75, y: 35 },
            { x: 55, y: 35 },
          ],
        },
        {
          id: 'bow-tie',
          closed: true,
          vertices: [
            { x: 10, y: 60 },
            { x: 30, y: 80 },
            { x: 10, y: 80 },
            { x: 30, y: 60 },
          ],
        },
      ],
      points: [
        { id: 'free-1', name: 'Свободная 1', position: { x: 2, y: 2 } },
        { id: 'free-2', name: 'Свободная 2', position: { x: 40, y: 50 } },
        { id: 'free-3', name: 'Свободная 3', position: { x: 12, y: 70 } },
        { id: 'free-4', name: 'Свободная 4', position: { x: 85, y: 85 } },
      ],
    })

    expect(validateMapGeometry(map)).toEqual({ valid: true, issues: [] })
    expect(checkPointPlacement(map, { x: 20, y: 20 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(map, { x: 10, y: 10 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(map, { x: 60, y: 20 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(map, { x: 40, y: 30 }).allowed).toBe(true)
    expect(checkPointPlacement(map, { x: 20, y: 75 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(map, { x: 20, y: 65 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(map, { x: 20, y: 70 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(map, { x: 12, y: 70 }).allowed).toBe(true)
  })

  it('применяет even-odd к отдельному самопересекающемуся препятствию на карте', () => {
    const star = [0, 2, 4, 1, 3].map((step) => {
      const angle = -Math.PI / 2 + (step * 2 * Math.PI) / 5
      return { x: 50 + 30 * Math.cos(angle), y: 50 + 30 * Math.sin(angle) }
    })
    const map = makeMap({
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      obstacles: [{ id: 'star', closed: true, vertices: star }],
    })

    expect(checkPointPlacement(map, { x: 50, y: 50 }).allowed).toBe(true)
    expect(checkPointPlacement(map, { x: 50, y: 35 }).reason).toBe('OBSTACLE')
  })

  it('не считает стеной отменённый even-odd участок замкнутого контура', () => {
    const spur = {
      id: 'spur',
      name: 'Шпора',
      closed: true,
      vertices: [
        { x: 5, y: 5 },
        { x: 10, y: 5 },
        { x: 10, y: 10 },
        { x: 5, y: 10 },
        { x: 5, y: 20 },
        { x: 5, y: 16 },
        { x: 5, y: 12 },
      ],
    }
    const map = makeMap({
      obstacles: [spur],
      points: [
        { id: 'door', name: 'Дверь', position: { x: 5, y: 15 } },
        { id: 'free', name: 'Свободная', position: { x: 2, y: 2 } },
      ],
    })

    expect(checkPointPlacement(map, { x: 5, y: 15 }).allowed).toBe(true)
    expect(checkPointPlacement(map, { x: 4.99, y: 15 }).allowed).toBe(true)
    expect(checkPointPlacement(map, { x: 5.01, y: 15 }).allowed).toBe(true)
    expect(checkPointPlacement(map, { x: 5, y: 20 }).allowed).toBe(true)
    expect(checkPointPlacement(map, { x: 7, y: 7 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(map, { x: 5, y: 8 }).reason).toBe('OBSTACLE')
    expect(validateMapGeometry(map).valid).toBe(true)

    expect(isPathAllowed(map, { x: 3, y: 15 }, { x: 7, y: 15 }, 0.25)).toBe(true)
    expect(isPathAllowed(map, { x: 5.1, y: 14 }, { x: 5.1, y: 17 }, 0.25)).toBe(true)

    const partialOverlap = {
      id: 'partial-overlap',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 5, y: 10 },
        { x: 5, y: 20 },
        { x: 5, y: 15 },
        { x: 0, y: 15 },
      ],
    }
    const lShapeMap = makeMap({
      bounds: { x: 0, y: 0, width: 30, height: 30 },
      obstacles: [partialOverlap],
    })

    expect(checkPointPlacement(lShapeMap, { x: 5, y: 17.5 }).allowed).toBe(true)
    expect(checkPointPlacement(lShapeMap, { x: 5, y: 20 }).allowed).toBe(true)
    expect(checkPointPlacement(lShapeMap, { x: 2.5, y: 12.5 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(lShapeMap, { x: 5, y: 12.5 }).reason).toBe('OBSTACLE')
    expect(isPathAllowed(lShapeMap, { x: 3, y: 17.5 }, { x: 7, y: 17.5 }, 0.25)).toBe(true)
    expect(validateMapGeometry(lShapeMap).valid).toBe(true)
  })

  it('сохраняет точные узлы при наклонном частичном перекрытии независимо от обхода', () => {
    const raw = [
      { x: 5, y: 3 },
      { x: 7, y: 23 },
      { x: 6, y: 13 },
      { x: 2, y: 16 },
      { x: 2, y: 3 },
    ]
    const variants = [
      ['given', raw],
      ['reversed', [...raw].reverse()],
      ['rotated', [...raw.slice(2), ...raw.slice(0, 2)]],
    ] as const

    for (const [label, vertices] of variants) {
      const map = makeMap({
        obstacles: [{ id: label, closed: true, vertices: [...vertices] }],
        points: [
          { id: 'outside', name: 'Снаружи', position: { x: 1, y: 13 } },
          { id: 'inside', name: 'Внутри', position: { x: 3, y: 13 } },
        ],
      })

      expect(checkPointPlacement(map, { x: 1, y: 13 }).allowed).toBe(true)
      expect(checkPointPlacement(map, { x: 3, y: 13 }).reason).toBe('OBSTACLE')
      expect(checkPath(map, { x: 3, y: 13 }, { x: 4, y: 13 }, 0.25).reason).toBe(
        'OBSTACLE',
      )
      expect(validateMapGeometry(map).issues.map((issue) => issue.pointId)).toEqual([
        'inside',
      ])

      const segments = getNormalizedPolygonSegments(vertices)
      for (const segment of segments) {
        for (const point of [segment.start, segment.end]) {
          expect(
            raw.some((vertex) => vertex.x === point.x && vertex.y === point.y),
          ).toBe(true)
        }
      }
    }
  })

  it('не зависит от ссылок на отсоединённые вершины при кэшировании', () => {
    const openMap = makeMap({
      obstacles: [
        {
          id: 'wall',
          closed: false,
          vertices: [
            { x: 5, y: 10 },
            { x: 15, y: 10 },
          ],
        },
      ],
      points: [{ id: 'door', name: 'Дверь', position: { x: 10, y: 10 } }],
    })
    const wall = openMap.obstacles[0]!
    expect(checkPath(openMap, { x: 10, y: 8 }, { x: 10, y: 12 }, 0.25).reason).toBe('WALL')

    const retired = wall.vertices
    wall.vertices = retired.map((vertex) => ({ ...vertex }))
    retired.forEach((vertex) => {
      vertex.y = 18
    })
    expect(checkPath(openMap, { x: 10, y: 8 }, { x: 10, y: 12 }, 0.25).reason).toBe(
      'WALL',
    )
    expect(isPathAllowed(openMap, { x: 10, y: 16 }, { x: 10, y: 20 }, 0.25)).toBe(true)
    expect(validateMapGeometry(openMap).valid).toBe(false)
    expect(
      checkPath(MapSchema.parse(openMap), { x: 10, y: 8 }, { x: 10, y: 12 }, 0.25)
        .reason,
    ).toBe('WALL')

    const closedMap = makeMap({
      obstacles: [
        {
          id: 'square',
          closed: true,
          vertices: [
            { x: 5, y: 5 },
            { x: 10, y: 5 },
            { x: 10, y: 10 },
            { x: 5, y: 10 },
          ],
        },
      ],
    })
    const closed = closedMap.obstacles[0]!
    expect(isPointAllowed(closedMap, { x: 7, y: 7 })).toBe(false)
    expect(isPointInFilledPolygon({ x: 7, y: 7 }, closed.vertices)).toBe(true)

    const oldVertices = [...closed.vertices]
    closed.vertices.splice(0, closed.vertices.length, ...closed.vertices.map((at) => ({ ...at })))
    oldVertices.forEach((at) => {
      at.x += 12
    })
    expect(checkPointPlacement(closedMap, { x: 7, y: 7 }).reason).toBe('OBSTACLE')
    expect(isPointAllowed(closedMap, { x: 19, y: 7 })).toBe(true)
    expect(isPointInFilledPolygon({ x: 7, y: 7 }, closed.vertices)).toBe(true)

    closed.closed = false
    expect(isPointAllowed(closedMap, { x: 7, y: 7 })).toBe(true)
    expect(checkPointPlacement(closedMap, { x: 10, y: 7 }).reason).toBe('WALL')
    closed.closed = true
    expect(checkPointPlacement(closedMap, { x: 7, y: 7 }).reason).toBe('OBSTACLE')
    closed.vertices.length = 2
    expect(validateMapGeometry(closedMap).valid).toBe(false)
  })

  it('сохраняет зазор прямоугольника в локальных координатах при большом переносе', () => {
    const width = 30 - 2 ** -15
    const radius = 0.99999
    const offset = 1e12
    const local = makeMap({
      bounds: { x: 0, y: 0, width, height: 10 },
    })
    const translated = makeMap({
      bounds: { x: offset, y: 0, width, height: 10 },
    })

    expect(boundsClearance(translated.bounds, { x: offset + 29, y: 5 })).toBe(
      width - 29,
    )
    expect(checkPosition(local, { x: 29, y: 5 }, radius).reason).toBe('MAP_BOUNDARY')
    expect(checkPosition(translated, { x: offset + 29, y: 5 }, radius).reason).toBe(
      'MAP_BOUNDARY',
    )
  })

  it('сохраняет короткие ненулевые рёбра и инварианты разбиения, ориентации и сдвига', () => {
    const edgeLength = 2 ** -31
    const y = 10 + edgeLength / 2
    const standard = [
      { x: 5, y: 5 },
      { x: 10, y: 5 },
      { x: 10, y: 15 },
      { x: 5, y: 15 },
    ]
    const subdivided = [
      { x: 5, y: 5 },
      { x: 10, y: 5 },
      { x: 10, y: 10 },
      { x: 10, y: 10 + edgeLength },
      { x: 10, y: 15 },
      { x: 5, y: 15 },
    ]
    const shift = { x: 4096, y: 8192 }
    const shiftedSubdivided = subdivided.map((point) => ({
      x: point.x + shift.x,
      y: point.y + shift.y,
    }))
    const shiftedStandard = standard.map((point) => ({
      x: point.x + shift.x,
      y: point.y + shift.y,
    }))
    const largeBounds = { x: 0, y: 0, width: 10000, height: 10000 }
    const cases = [
      { label: 'standard', vertices: standard, dx: 0, dy: 0, bounds: undefined },
      {
        label: 'zero subdivision',
        vertices: [
          { x: 5, y: 5 },
          { x: 10, y: 5 },
          { x: 10, y: 10 },
          { x: 10, y: 10 },
          { x: 10, y: 15 },
          { x: 5, y: 15 },
        ],
        dx: 0,
        dy: 0,
        bounds: undefined,
      },
      { label: 'short edge', vertices: subdivided, dx: 0, dy: 0, bounds: undefined },
      {
        label: 'short edge reversed',
        vertices: [...subdivided].reverse(),
        dx: 0,
        dy: 0,
        bounds: undefined,
      },
      {
        label: 'standard shifted',
        vertices: shiftedStandard,
        dx: shift.x,
        dy: shift.y,
        bounds: largeBounds,
      },
      {
        label: 'short edge shifted',
        vertices: shiftedSubdivided,
        dx: shift.x,
        dy: shift.y,
        bounds: largeBounds,
      },
    ] as const

    for (const testCase of cases) {
      const inside = { x: 7 + testCase.dx, y: y + testCase.dy }
      const outside = { x: 4 + testCase.dx, y: y + testCase.dy }
      const map = makeMap({
        bounds: testCase.bounds,
        obstacles: [
          { id: 'room', closed: true, vertices: [...testCase.vertices] },
        ],
        points: [
          { id: 'inside', name: 'Внутри', position: inside },
          { id: 'outside', name: 'Снаружи', position: outside },
        ],
      })

      expect(isPointInFilledPolygon(outside, testCase.vertices), testCase.label).toBe(
        false,
      )
      expect(isPointInFilledPolygon(inside, testCase.vertices), testCase.label).toBe(
        true,
      )
      expect(
        checkPath(
          map,
          { x: 6 + testCase.dx, y: y + testCase.dy },
          { x: 8 + testCase.dx, y: y + testCase.dy },
          0.25,
        ).reason,
        testCase.label,
      ).toBe('OBSTACLE')
      expect(isPositionAllowed(map, outside, 0.25), testCase.label).toBe(true)
      expect(
        validateMapGeometry(map).issues.map((issue) => issue.pointId),
        testCase.label,
      ).toEqual(['inside'])
    }

    const withExtraVertex = [
      { x: 5, y: 5 },
      { x: 7.5, y: 5 },
      { x: 10, y: 5 },
      { x: 10, y: 15 },
      { x: 5, y: 15 },
    ]
    for (const vertices of [standard, withExtraVertex, [...withExtraVertex].reverse()]) {
      expect(isPointInFilledPolygon({ x: 7, y: 10 }, vertices)).toBe(true)
      expect(isPointInFilledPolygon({ x: 4, y: 10 }, vertices)).toBe(false)
      expect(
        getNormalizedPolygonSegments(vertices).every(
          (segment) =>
            segment.start.x !== segment.end.x || segment.start.y !== segment.end.y,
        ),
      ).toBe(true)
    }
  })

  it('точно считает зазор у широкой карты с отрицательным началом', () => {
    const large = 2 ** 60
    for (const flip of [false, true]) {
      const bounds = flip
        ? { x: 0, y: -large, width: 1024, height: large + 256 }
        : { x: -large, y: 0, width: large + 256, height: 1024 }
      const penetrating = flip ? { x: 512, y: 120 } : { x: 120, y: 512 }
      const clear = flip ? { x: 512, y: 192 } : { x: 192, y: 512 }
      const map = makeMap({ bounds })

      expect(validateMapGeometry(map).valid).toBe(true)
      expect(boundsClearance(bounds, penetrating)).toBe(136)
      expect(checkPosition(map, penetrating, 150).reason).toBe('MAP_BOUNDARY')
      expect(
        checkPath(
          map,
          flip ? { x: 512, y: 100 } : { x: 100, y: 512 },
          penetrating,
          150,
        ).reason,
      ).toBe('MAP_BOUNDARY')
      expect(boundsClearance(bounds, clear)).toBe(64)
      expect(isPositionAllowed(map, clear, 0.25)).toBe(true)
    }
  })

  it('сохраняет остаток в один ULP при частичном перекрытии в любом обходе', () => {
    const d = 2 ** -49
    const y = 10 + d
    const yEnd = y + d
    const traced = [
      { x: 5, y: 5 },
      { x: 10, y: 5 },
      { x: 10, y },
      { x: 10, y: 2 },
      { x: 10, y: yEnd },
      { x: 10, y: 15 },
      { x: 5, y: 15 },
    ]
    const variants = [
      ['forward', traced],
      ['reversed', [...traced].reverse()],
      ['rotated', [...traced.slice(2), ...traced.slice(0, 2)]],
    ] as const

    for (const [label, vertices] of variants) {
      const inside = { x: 7, y }
      const outside = { x: 4, y }
      const map = makeMap({
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        obstacles: [{ id: 'room', closed: true, vertices: [...vertices] }],
        points: [
          { id: 'inside', name: 'Внутри', position: inside },
          { id: 'outside', name: 'Снаружи', position: outside },
        ],
      })

      expect(isPointInFilledPolygon(inside, vertices), label).toBe(true)
      expect(isPointInFilledPolygon(outside, vertices), label).toBe(false)
      expect(
        checkPath(map, { x: 6, y }, { x: 8, y }, 0.25).reason,
        label,
      ).toBe('OBSTACLE')
      expect(isPositionAllowed(map, outside, 0.25), label).toBe(true)
      expect(
        validateMapGeometry(map).issues.map((issue) => issue.pointId),
        label,
      ).toEqual(['inside'])
      expect(
        getNormalizedPolygonSegments(vertices).some(
          (segment) =>
            segment.start.x === 10 &&
            segment.end.x === 10 &&
            ((segment.start.y === y && segment.end.y === yEnd) ||
              (segment.start.y === yEnd && segment.end.y === y)),
        ),
        label,
      ).toBe(true)
    }
  })

  it.each([
    {
      label: 'наклон +1',
      left: 5,
      minY: 5,
      maxY: 13,
      a: { x: 10, y: 5 },
      split: { x: 14, y: 9 },
      b: { x: 18, y: 13 },
      sampleY: 7,
      boundaryX: 12,
      inside: { x: 8, y: 7 },
      outside: { x: 4, y: 7 },
      rightOutside: { x: 20, y: 7 },
    },
    {
      label: 'наклон -1',
      left: 25,
      minY: 5,
      maxY: 13,
      a: { x: 40, y: 5 },
      split: { x: 36, y: 9 },
      b: { x: 32, y: 13 },
      sampleY: 7,
      boundaryX: 38,
      inside: { x: 30, y: 7 },
      outside: { x: 45, y: 7 },
      rightOutside: { x: 50, y: 7 },
    },
    {
      label: 'крутой наклон',
      left: 55,
      minY: 5,
      maxY: 13,
      a: { x: 60, y: 5 },
      split: { x: 62, y: 9 },
      b: { x: 64, y: 13 },
      sampleY: 7,
      boundaryX: 61,
      inside: { x: 58, y: 7 },
      outside: { x: 50, y: 7 },
      rightOutside: { x: 75, y: 7 },
    },
    {
      label: 'пологий наклон',
      left: 5,
      minY: 60,
      maxY: 64,
      a: { x: 10, y: 60 },
      split: { x: 14, y: 62 },
      b: { x: 18, y: 64 },
      sampleY: 62,
      boundaryX: 14,
      inside: { x: 8, y: 62 },
      outside: { x: 4, y: 62 },
      rightOutside: { x: 25, y: 62 },
    },
  ])('сохраняет разбиение наклонной стороны: $label', (testCase) => {
    const bottomLeft = { x: testCase.left, y: testCase.minY }
    const topLeft = { x: testCase.left, y: testCase.maxY }
    const simple = [bottomLeft, testCase.a, testCase.b, topLeft]
    const subdivided = [
      bottomLeft,
      testCase.a,
      testCase.split,
      testCase.b,
      topLeft,
    ]
    const variants = [
      ['simple', simple],
      ['subdivided', subdivided],
      ['reversed', [...subdivided].reverse()],
      ['rotated', [...subdivided.slice(2), ...subdivided.slice(0, 2)]],
    ] as const

    for (const [variant, vertices] of variants) {
      const map = makeMap({
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        obstacles: [{ id: 'room', closed: true, vertices: [...vertices] }],
        points: [
          { id: 'inside', name: 'Внутри', position: testCase.inside },
          { id: 'outside', name: 'Снаружи', position: testCase.outside },
        ],
      })
      const label = `${testCase.label}/${variant}`

      expect(checkPointPlacement(map, testCase.inside).reason, label).toBe('OBSTACLE')
      expect(isPositionAllowed(map, testCase.outside, 0.25), label).toBe(true)
      expect(
        isPositionAllowed(map, testCase.rightOutside, 0.25),
        label,
      ).toBe(true)
      expect(
        checkPath(
          map,
          testCase.rightOutside,
          testCase.inside,
          0.25,
        ).reason,
        label,
      ).toBe('OBSTACLE')
      expect(
        checkPath(
          map,
          testCase.inside,
          { x: testCase.inside.x + 1, y: testCase.sampleY },
          0.25,
        ).reason,
        label,
      ).toBe('OBSTACLE')
      expect(
        checkPath(
          map,
          { x: testCase.boundaryX + 2, y: testCase.sampleY },
          { x: testCase.boundaryX - 2, y: testCase.sampleY },
          0.25,
        ).reason,
        label,
      ).toBe('OBSTACLE')
      expect(
        validateMapGeometry(map).issues.map((issue) => issue.pointId),
        label,
      ).toEqual(['inside'])

      const segments = getNormalizedPolygonSegments(vertices)
      expect(
        segments.every(
          (segment) =>
            segment.start.x !== segment.end.x || segment.start.y !== segment.end.y,
        ),
        label,
      ).toBe(true)
    }
  })

  it('сохраняет открытые стены и объединение разных заполненных контуров', () => {
    const map = makeMap({
      obstacles: [
        {
          id: 'open',
          closed: false,
          vertices: [
            { x: 5, y: 5 },
            { x: 10, y: 5 },
          ],
        },
        {
          id: 'first',
          closed: true,
          vertices: [
            { x: 15, y: 5 },
            { x: 25, y: 5 },
            { x: 25, y: 15 },
            { x: 15, y: 15 },
          ],
        },
        {
          id: 'second',
          closed: true,
          vertices: [
            { x: 20, y: 10 },
            { x: 28, y: 10 },
            { x: 28, y: 18 },
            { x: 20, y: 18 },
          ],
        },
      ],
    })

    expect(checkPointPlacement(map, { x: 7.5, y: 5 }).reason).toBe('WALL')
    expect(checkPointPlacement(map, { x: 7.5, y: 10 }).allowed).toBe(true)
    expect(checkPointPlacement(map, { x: 22, y: 12 }).reason).toBe('OBSTACLE')
    expect(checkPointPlacement(map, { x: 26, y: 16 }).reason).toBe('OBSTACLE')
    expect(checkPath(map, { x: 20, y: 12 }, { x: 26, y: 16 }).reason).toBe('OBSTACLE')
  })

  it('сообщает о недопустимых точках при проверке геометрии карты', () => {
    const map = makeMap({
      bounds: { x: 0, y: 0, width: 30, height: 30 },
      obstacles: [
        {
          id: 'wall-1',
          name: 'Стена',
          closed: false,
          vertices: [
            { x: 5, y: 10 },
            { x: 15, y: 10 },
          ],
        },
        {
          id: 'obstacle-1',
          name: 'Колонна',
          closed: true,
          vertices: [
            { x: 20, y: 20 },
            { x: 25, y: 20 },
            { x: 25, y: 25 },
            { x: 20, y: 25 },
          ],
        },
      ],
      points: [
        { id: 'outside', name: 'Снаружи', position: { x: -1, y: 5 } },
        { id: 'boundary', name: 'На границе', position: { x: 0, y: 5 } },
        { id: 'on-wall', name: 'На стене', position: { x: 10, y: 10 } },
        { id: 'in-obstacle', name: 'В препятствии', position: { x: 22, y: 22 } },
        { id: 'valid', name: 'Допустимая', position: { x: 5, y: 5 } },
      ],
    })

    const result = validateMapGeometry(map)
    expect(result.valid).toBe(false)

    const byPoint = new Map(result.issues.map((issue) => [issue.pointId, issue]))
    expect(byPoint.get('outside')).toMatchObject({
      code: 'POINT_OUTSIDE_BOUNDS',
      field: 'points.0.position',
    })
    expect(byPoint.get('boundary')).toMatchObject({
      code: 'POINT_ON_BOUNDARY',
      field: 'points.1.position',
    })
    expect(byPoint.get('on-wall')).toMatchObject({
      code: 'POINT_ON_WALL',
      obstacleId: 'wall-1',
      field: 'points.2.position',
    })
    expect(byPoint.get('in-obstacle')).toMatchObject({
      code: 'POINT_IN_OBSTACLE',
      obstacleId: 'obstacle-1',
      field: 'points.3.position',
    })
    expect(byPoint.has('valid')).toBe(false)
    expect(result.issues).toHaveLength(4)
  })

  it('терпит вырожденные рёбра, но проверяет конечность данных', () => {
    const map = makeMap({
      obstacles: [
        {
          id: 'degenerate-wall',
          closed: false,
          vertices: [
            { x: 2, y: 2 },
            { x: 2, y: 2 },
            { x: 8, y: 2 },
          ],
        },
        {
          id: 'repeated-start',
          closed: true,
          vertices: [
            { x: 15, y: 15 },
            { x: 25, y: 15 },
            { x: 15, y: 25 },
            { x: 15, y: 15 },
          ],
        },
      ],
    })

    expect(validateMapGeometry(map).valid).toBe(true)
    expect(checkPointPlacement(map, { x: 5, y: 2 }).reason).toBe('WALL')
    expect(checkPointPlacement(map, { x: 18, y: 17 }).reason).toBe('OBSTACLE')

    const invalid = makeMap()
    invalid.obstacles.push({
      id: 'short-wall',
      name: '',
      closed: false,
      vertices: [{ x: 1, y: 1 }],
    })
    expect(validateMapGeometry(invalid).issues[0]).toMatchObject({
      code: 'INVALID_OBSTACLE',
      obstacleId: 'short-wall',
      field: 'obstacles.0.vertices',
    })

    const invalidBounds = makeMap()
    invalidBounds.bounds.width = 0
    expect(validateMapGeometry(invalidBounds).issues[0]?.code).toBe('INVALID_BOUNDS')

    const nonFinite = makeMap()
    nonFinite.obstacles.push({
      id: 'nan-wall',
      name: '',
      closed: false,
      vertices: [
        { x: Number.NaN, y: 0 },
        { x: 1, y: 1 },
      ],
    })
    expect(validateMapGeometry(nonFinite).issues.some((issue) => issue.code === 'INVALID_OBSTACLE')).toBe(
      true,
    )
  })
})

describe('радиус диска, границы и траектория', () => {
  it('не позволяет диску выйти за границу карты и касаться её', () => {
    const map = makeMap({ bounds: { x: 0, y: 0, width: 20, height: 20 } })

    expect(checkPosition(map, { x: 1, y: 10 }, 1)).toMatchObject({
      allowed: false,
      reason: 'MAP_BOUNDARY',
    })
    expect(isPositionAllowed(map, { x: 1.01, y: 10 }, 1)).toBe(true)
    expect(isPositionAllowed(map, { x: 0.5, y: 10 }, 1)).toBe(false)
    expect(isPositionAllowed(map, { x: 19, y: 10 }, 1)).toBe(false)
    expect(isPositionAllowed(map, { x: 18.99, y: 10 }, 1)).toBe(true)
    expect(checkPosition(map, { x: 0, y: 10 }).reason).toBe('MAP_BOUNDARY')
    expect(checkPosition(map, { x: -0.1, y: 10 }).reason).toBe('OUTSIDE_BOUNDS')

    expect(isPathAllowed(map, { x: 2, y: 2 }, { x: 18, y: 18 })).toBe(true)
    expect(checkPath(map, { x: 2, y: 2 }, { x: 20, y: 18 }).reason).toBe('MAP_BOUNDARY')
    expect(checkPath(map, { x: 2, y: 2 }, { x: 20.1, y: 18 }).reason).toBe('OUTSIDE_BOUNDS')
    expect(checkPath(map, { x: 2, y: 2 }, { x: 18, y: 2 }, 2).reason).toBe('MAP_BOUNDARY')
    expect(isPathAllowed(map, { x: 2.01, y: 2.01 }, { x: 17.99, y: 17.99 }, 2)).toBe(true)
  })

  it('обнаруживает пересечение траектории диска со стеной при свободной оси', () => {
    const map = makeMap({
      obstacles: [
        {
          id: 'wall',
          name: 'Стена',
          closed: false,
          vertices: [
            { x: 5, y: 10 },
            { x: 15, y: 10 },
          ],
        },
      ],
    })

    expect(checkPosition(map, { x: 10, y: 10 }).reason).toBe('WALL')
    expect(checkPosition(map, { x: 10, y: 12 }).allowed).toBe(true)
    expect(checkPosition(map, { x: 10, y: 12 }, 1.9).allowed).toBe(true)
    expect(checkPosition(map, { x: 10, y: 12 }, 2)).toMatchObject({
      allowed: false,
      reason: 'WALL',
      obstacleId: 'wall',
    })

    const from = { x: 3, y: 11.5 }
    const to = { x: 17, y: 11.5 }
    expect(isPathAllowed(map, from, to)).toBe(true)
    expect(isPathAllowed(map, from, to, 1)).toBe(true)
    expect(checkPath(map, from, to, 1.5)).toMatchObject({
      allowed: false,
      reason: 'WALL',
      obstacleId: 'wall',
    })
    expect(checkPath(map, from, to, 2).reason).toBe('WALL')
    expect(checkPath(map, { x: 10, y: 5 }, { x: 10, y: 15 }).reason).toBe('WALL')
    expect(checkPath(map, { x: 2, y: 9 }, { x: 18, y: 9 }, 1).reason).toBe('WALL')
    expect(isPathAllowed(map, { x: 2, y: 9 }, { x: 18, y: 9 }, 0.9)).toBe(true)
  })

  it('блокирует почти параллельное пересечение и касание диском в обоих направлениях', () => {
    const d = 2 ** -20
    const crossing = makeMap({
      obstacles: [
        {
          id: 'wall',
          closed: false,
          vertices: [
            { x: 3, y: 10 },
            { x: 25, y: 10 },
          ],
        },
      ],
    })
    const a = { x: 4, y: 10 + 6 * d }
    const b = { x: 24, y: 10 - 2 * d }
    expect(checkPath(crossing, a, b).reason).toBe('WALL')
    expect(checkPath(crossing, b, a).reason).toBe('WALL')

    const tangentMap = makeMap({
      obstacles: [
        {
          id: 'tip',
          name: 'Стена',
          closed: false,
          vertices: [
            { x: 6, y: 10 - 18 * 2 ** -21 },
            { x: 24, y: 10 },
          ],
        },
      ],
    })
    const from = { x: 5, y: 10.25 }
    const to = { x: 25, y: 10.25 }
    expect(isPathAllowed(tangentMap, from, to)).toBe(true)
    expect(checkPath(tangentMap, from, to, 0.25)).toMatchObject({
      allowed: false,
      reason: 'WALL',
      obstacleId: 'tip',
    })
    expect(checkPath(tangentMap, to, from, 0.25)).toMatchObject({
      allowed: false,
      reason: 'WALL',
      obstacleId: 'tip',
    })

    const overlapFrom = { x: 5, y: 10.25 - d }
    const overlapTo = { x: 25, y: 10.25 - d }
    expect(isPathAllowed(tangentMap, overlapFrom, overlapTo)).toBe(true)
    expect(isPositionAllowed(tangentMap, overlapFrom, 0.25)).toBe(true)
    expect(isPositionAllowed(tangentMap, overlapTo, 0.25)).toBe(true)
    expect(checkPath(tangentMap, overlapFrom, overlapTo, 0.25).reason).toBe('WALL')

    const clearFrom = { x: 5, y: 10.25001 }
    const clearTo = { x: 25, y: 10.25001 }
    expect(isPathAllowed(tangentMap, clearFrom, clearTo, 0.25)).toBe(true)
  })

  it('учитывает радиус диска у заполненного препятствия', () => {
    const map = makeMap({
      obstacles: [
        {
          id: 'block',
          name: 'Блок',
          closed: true,
          vertices: [
            { x: 5, y: 5 },
            { x: 15, y: 5 },
            { x: 15, y: 15 },
            { x: 5, y: 15 },
          ],
        },
      ],
    })

    expect(checkPosition(map, { x: 10, y: 10 }).reason).toBe('OBSTACLE')
    expect(checkPosition(map, { x: 5, y: 10 }).reason).toBe('OBSTACLE')
    expect(isPositionAllowed(map, { x: 17, y: 10 }, 1)).toBe(true)
    expect(checkPosition(map, { x: 17, y: 10 }, 2)).toMatchObject({
      allowed: false,
      reason: 'OBSTACLE',
      obstacleId: 'block',
    })
    expect(checkPath(map, { x: 3, y: 10 }, { x: 17, y: 10 }).reason).toBe('OBSTACLE')
    expect(isPathAllowed(map, { x: 3, y: 17 }, { x: 17, y: 17 })).toBe(true)
    expect(isPathAllowed(map, { x: 3, y: 17 }, { x: 17, y: 17 }, 1)).toBe(true)
    expect(checkPath(map, { x: 3, y: 17 }, { x: 17, y: 17 }, 2).reason).toBe('OBSTACLE')
  })

  it('отклоняет переполнение границ и неподдерживаемые координаты', () => {
    const hugeBounds = makeMap({
      bounds: { x: 1.1e308, y: -5e307, width: 7e307, height: 1e308 },
    })
    const hugeValidation = validateMapGeometry(hugeBounds)
    expect(hugeValidation.valid).toBe(false)
    expect(hugeValidation.issues.map((issue) => issue.code)).toContain('INVALID_BOUNDS')
    expect(checkPosition(hugeBounds, { x: 1.7e308, y: 0 }, 2e307)).toMatchObject({
      allowed: false,
      reason: 'UNSUPPORTED_COORDINATES',
    })

    const overflowingSum = makeMap()
    overflowingSum.bounds = { x: 6e99, y: 0, width: 6e99, height: 1 }
    expect(validateMapGeometry(overflowingSum).issues[0]?.code).toBe('INVALID_BOUNDS')
    expect(checkPosition(overflowingSum, { x: 5e99, y: 0.5 }).reason).toBe(
      'UNSUPPORTED_COORDINATES',
    )

    const hugeWall = {
      id: 'huge-wall',
      name: 'Огромная стена',
      closed: false,
      vertices: [
        { x: 5e199, y: 1e199 },
        { x: 5e199, y: 9e199 },
      ],
    }
    const hugeWallMap = makeMap({
      bounds: { x: 0, y: 0, width: 1e200, height: 1e200 },
      obstacles: [hugeWall],
      points: [
        { id: 'wall-door', name: 'Дверь', position: { x: 5e199, y: 5e199 } },
      ],
    })
    expect(validateMapGeometry(hugeWallMap).valid).toBe(false)
    expect(checkPath(hugeWallMap, { x: 2e199, y: 5e199 }, { x: 8e199, y: 5e199 })).toMatchObject({
      allowed: false,
      reason: 'UNSUPPORTED_COORDINATES',
    })
    expect(validateMapGeometry(makeMap({ bounds: hugeWallMap.bounds, obstacles: [hugeWall] })).valid).toBe(
      false,
    )
    expect(
      Number.isNaN(
        distancePointToSegment(
          { x: 5e199, y: 5e199 },
          hugeWall.vertices[0]!,
          hugeWall.vertices[1]!,
        ),
      ),
    ).toBe(true)
    expect(
      Number.isNaN(
        distanceBetweenSegments(
          { x: 2e199, y: 5e199 },
          { x: 8e199, y: 5e199 },
          hugeWall.vertices[0]!,
          hugeWall.vertices[1]!,
        ),
      ),
    ).toBe(true)

    const supportedHuge = makeMap({
      bounds: { x: 0, y: 0, width: 1e99, height: 1e99 },
    })
    expect(validateMapGeometry(supportedHuge).valid).toBe(true)
    expect(isPositionAllowed(supportedHuge, { x: 5e98, y: 5e98 }, 1e97)).toBe(true)
  })

  it('не пропускает путь и точку при нечисловых данных препятствия', () => {
    const map = makeMap()
    map.obstacles.push({
      id: 'nan-wall',
      name: '',
      closed: false,
      vertices: [
        { x: Number.NaN, y: 0 },
        { x: 1, y: 1 },
      ],
    })

    expect(checkPosition(map, { x: 5, y: 5 })).toMatchObject({
      allowed: false,
      reason: 'UNSUPPORTED_COORDINATES',
      obstacleId: 'nan-wall',
    })
    expect(checkPath(map, { x: 5, y: 5 }, { x: 6, y: 6 })).toMatchObject({
      allowed: false,
      reason: 'UNSUPPORTED_COORDINATES',
      obstacleId: 'nan-wall',
    })
    expect(validateMapGeometry(map).issues.some((issue) => issue.code === 'INVALID_OBSTACLE')).toBe(
      true,
    )
  })

  it('запрещает нулевой путь на стене и некорректный радиус', () => {
    const map = makeMap({
      obstacles: [
        {
          id: 'wall',
          closed: false,
          vertices: [
            { x: 5, y: 5 },
            { x: 15, y: 5 },
          ],
        },
      ],
    })

    expect(checkPath(map, { x: 5, y: 5 }, { x: 5, y: 5 }).reason).toBe('WALL')
    expect(isPathAllowed(map, { x: 5, y: 6 }, { x: 5, y: 6 })).toBe(true)
    expect(checkPosition(map, { x: Number.NaN, y: 5 }).reason).toBe('INVALID_POSITION')
    expect(() => checkPosition(map, { x: 5, y: 6 }, -1)).toThrow(RangeError)
    expect(() => checkPath(map, { x: 5, y: 6 }, { x: 6, y: 6 }, Number.NaN)).toThrow(
      RangeError,
    )
  })
})
