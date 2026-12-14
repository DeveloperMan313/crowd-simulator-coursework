import { describe, expect, it } from 'vitest'
import type { Vec2 } from '@/models/common'
import type { MapEntity, MapObstacle, MapPoint } from '@/models/map'
import { checkPath, isPathAllowed } from '@/engine/geometry'
import {
  DEFAULT_GRID_CELL_SIZE_M,
  FLOW_DIRECTION_NONE,
  cellCenter,
  cellIndex,
  containingCellIndex,
  estimateNavigationMemory,
  isDirectPathClear,
  prepareNavigation,
  resolveMaxActiveRadius,
  type NavigationProgress,
} from './index'

function makePoint(id: string, x: number, y: number): MapPoint {
  return {
    id,
    name: id,
    position: { x, y },
    room: { capacity: 500, throughput: 2 },
  }
}

function openWall(
  id: string,
  vertices: readonly Vec2[],
): MapObstacle {
  return { id, name: id, closed: false, vertices: [...vertices] }
}

function closedObstacle(
  id: string,
  vertices: readonly Vec2[],
): MapObstacle {
  return { id, name: id, closed: true, vertices: [...vertices] }
}

function makeMap(options: {
  width?: number
  height?: number
  obstacles?: readonly MapObstacle[]
  points: readonly MapPoint[]
}): MapEntity {
  return {
    id: 'map',
    name: 'Map',
    bounds: {
      x: 0,
      y: 0,
      width: options.width ?? 10,
      height: options.height ?? 10,
    },
    obstacles: [...(options.obstacles ?? [])],
    points: [...options.points],
  }
}

function pathLength(points: readonly Vec2[]): number {
  let length = 0
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!
    const current = points[index]!
    length += Math.hypot(current.x - previous.x, current.y - previous.y)
  }
  return length
}

describe('подготовка навигации и максимальный радиус', () => {
  it('берёт максимальный радиус только среди активных участников', () => {
    expect(
      resolveMaxActiveRadius([
        { radiusM: 0.22 },
        { radiusM: 0.45, active: true },
        { radiusM: 2, active: false },
      ]),
    ).toBe(0.45)
    expect(() => resolveMaxActiveRadius([])).toThrow(RangeError)
    expect(() =>
      resolveMaxActiveRadius([{ radiusM: 0.2, active: false }]),
    ).toThrow(RangeError)
    expect(() => resolveMaxActiveRadius([{ radiusM: 0 }])).toThrow(RangeError)
  })

  it('строит сетку 0.20 м по умолчанию и компактные поля только для используемых целей', () => {
    const map = makeMap({
      points: [
        makePoint('a', 8.3, 2.1),
        makePoint('b', 2.2, 8.1),
        makePoint('unused', 5.1, 5.2),
      ],
    })
    const progress: NavigationProgress[] = []
    const system = prepareNavigation(
      {
        map,
        activeParticipants: [{ radiusM: 0.2 }, { radiusM: 0.35 }],
        goalPointIds: ['a', 'b', 'a'],
      },
      { onProgress: (value) => progress.push(value) },
    )

    expect(system.maxRadiusM).toBe(0.35)
    expect(system.cellSizeM).toBe(DEFAULT_GRID_CELL_SIZE_M)
    expect(system.grid.columns).toBe(50)
    expect(system.grid.rows).toBe(50)
    expect(system.goalPointIds).toEqual(['a', 'b'])
    expect(system.fields.size).toBe(2)
    expect(system.getField('unused')).toBeUndefined()
    expect(system.unreachableGoalCount).toBe(0)

    for (const id of ['a', 'b']) {
      const field = system.getField(id)!
      expect(field.status).toBe('ready')
      expect(field.directions).not.toBeNull()
      expect(field.directions!.byteLength).toBe(
        system.grid.cellCount,
      )
    }

    expect(progress.length).toBeGreaterThan(2)
    expect(progress[0]!.completed).toBe(0)
    expect(progress[progress.length - 1]!.phase).toBe('complete')
    expect(progress[progress.length - 1]!.fraction).toBe(1)
    for (let index = 1; index < progress.length; index += 1) {
      expect(progress[index]!.fraction).toBeGreaterThanOrEqual(
        progress[index - 1]!.fraction,
      )
    }
    expect(progress.some((item) => item.phase === 'fields')).toBe(true)

    const memory = estimateNavigationMemory(system)
    expect(memory.readyFieldCount).toBe(2)
    expect(memory.fieldBytes).toBe(system.grid.cellCount * 2)
    expect(memory.bytesPerCellPerField).toBe(1)
    expect(memory.totalBytes).toBeGreaterThan(memory.fieldBytes)
  })

  it('разрешает настраиваемую ячейку и отклоняет некорректные параметры', () => {
    const map = makeMap({
      points: [makePoint('a', 8.2, 4.2)],
    })
    const coarser = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['a'],
    }, { cellSizeM: 0.5 })
    expect(coarser.grid.columns).toBe(20)
    expect(coarser.cellSizeM).toBe(0.5)

    expect(() =>
      prepareNavigation({
        map,
        activeParticipants: [{ radiusM: 0.2 }],
        goalPointIds: ['a'],
      }, { cellSizeM: 0 }),
    ).toThrow(RangeError)
    expect(() =>
      prepareNavigation({
        map,
        activeParticipants: [{ radiusM: 0.2 }],
        goalPointIds: ['missing'],
      }),
    ).toThrow(/не найдена/)
  })
})

describe('прямой путь, видимость и сглаживание', () => {
  it('на пустой карте даёт прямой маршрут от старта вне центра ячейки', () => {
    const map = makeMap({
      points: [makePoint('goal', 8.3, 4.7)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }, { radiusM: 0.4 }],
      goalPointIds: ['goal'],
    })
    const start = { x: 1.1, y: 2.2 }
    const route = system.getRoute('goal', start)
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(true)
    expect(route.points).toHaveLength(2)
    expect(route.points[0]).toEqual(start)
    expect(route.points[1]).toEqual({ x: 8.3, y: 4.7 })
    const expected = Math.hypot(8.3 - 1.1, 4.7 - 2.2)
    expect(route.lengthM).toBeCloseTo(expected, 10)
    expect(system.getRouteLength('goal', start)).toBeCloseTo(expected, 10)

    const sample = system.sampleDirection('goal', start)
    expect(sample.status).toBe('ok')
    expect(sample.direction.x).toBeGreaterThan(0)
    expect(sample.direction.y).toBeGreaterThan(0)
    expect(Math.hypot(sample.direction.x, sample.direction.y)).toBeCloseTo(
      1,
      10,
    )
    const toGoalX = (8.3 - 1.1) / expected
    const toGoalY = (4.7 - 2.2) / expected
    expect(
      sample.direction.x * toGoalX + sample.direction.y * toGoalY,
    ).toBeGreaterThan(0.9)
  })

  it('различает свободный центральный луч и заблокированный проход диска', () => {
    const map = makeMap({
      width: 5,
      height: 5,
      obstacles: [
        openWall('wall', [
          { x: 2.5, y: 2.15 },
          { x: 2.5, y: 5 },
        ]),
      ],
      points: [makePoint('goal', 3.5, 2)],
    })
    const start = { x: 1, y: 2 }
    const goal = { x: 3.5, y: 2 }
    // Центральный луч y = 2 проходит в 0.15 м от конца стены.
    expect(isPathAllowed(map, start, goal, 0)).toBe(true)
    expect(isDirectPathClear(map, start, goal, 0)).toBe(true)
    expect(isDirectPathClear(map, start, goal, 0.2)).toBe(false)
    expect(isDirectPathClear(map, start, goal, 0.05)).toBe(true)

    const small = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.05 }],
      goalPointIds: ['goal'],
    })
    expect(small.getRoute('goal', start).direct).toBe(true)

    const large = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['goal'],
    })
    const route = large.getRoute('goal', start)
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(false)
    expect(route.lengthM).toBeGreaterThan(goal.x - start.x)
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          0.2,
        ).allowed,
      ).toBe(true)
    }
  })

  it('безопасно привязывает цель и старт вне центров ячеек у стены', () => {
    const map = makeMap({
      width: 10,
      height: 10,
      obstacles: [
        openWall('wall', [
          { x: 2.5, y: 0 },
          { x: 2.5, y: 8 },
        ]),
      ],
      points: [makePoint('goal', 3, 8.7)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['goal'],
    })
    const field = system.getField('goal')!
    expect(field.status).toBe('ready')
    expect(field.anchorCellIndex).toBeGreaterThanOrEqual(0)

    const start = { x: 2.26, y: 3 }
    const startCell = containingCellIndex(system.grid, start)
    expect(system.grid.weights[startCell]).toBe(0)
    const route = system.getRoute('goal', start)
    expect(route.status).toBe('ok')
    expect(route.points[0]).toEqual(start)
    expect(route.points[route.points.length - 1]).toEqual({
      x: 3,
      y: 8.7,
    })
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          0.2,
        ).allowed,
      ).toBe(true)
    }
  })

  it('не смешивает направления через стену при интерполяции', () => {
    const map = makeMap({
      obstacles: [
        openWall('wall', [
          { x: 5, y: 0 },
          { x: 5, y: 8 },
        ]),
      ],
      points: [makePoint('goal', 2, 2)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.05 }],
      goalPointIds: ['goal'],
    })
    const leftSample = system.sampleDirection('goal', { x: 4.94, y: 2 })
    expect(leftSample.status).toBe('ok')
    expect(leftSample.direction.x).toBeLessThan(-0.9)
    expect(Math.abs(leftSample.direction.y)).toBeLessThan(0.1)

    const rightSample = system.sampleDirection('goal', { x: 5.06, y: 2 })
    expect(rightSample.status).toBe('ok')
    // Справа от стены направление не должно вести сквозь стену налево.
    expect(rightSample.direction.x).toBeGreaterThan(-0.2)

    const route = system.getRoute('goal', { x: 8, y: 2 })
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(false)
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          0.05,
        ).allowed,
      ).toBe(true)
    }
  })
})

describe('препятствия, диагонали и недостижимость', () => {
  it('строит обход препятствия и возвращает полный маршрут с геометрической длиной', () => {
    const map = makeMap({
      obstacles: [
        openWall('wall', [
          { x: 5, y: 0 },
          { x: 5, y: 8.5 },
        ]),
      ],
      points: [makePoint('goal', 8, 2)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['goal'],
    })
    const start = { x: 2, y: 2 }
    const route = system.getRoute('goal', start)
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(false)
    expect(route.points.length).toBeGreaterThanOrEqual(3)
    expect(route.points[0]).toEqual(start)
    expect(route.points[route.points.length - 1]).toEqual({ x: 8, y: 2 })
    expect(route.lengthM).toBeCloseTo(pathLength(route.points), 10)
    expect(route.lengthM).toBeGreaterThan(Math.hypot(6, 0))
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          0.2,
        ).allowed,
      ).toBe(true)
    }
  })

  it('обходит заполненное препятствие на карте со смещёнными конечными границами', () => {
    const map: MapEntity = {
      id: 'offset-map',
      name: 'Offset map',
      bounds: { x: 100, y: -50, width: 5.3, height: 4.7 },
      obstacles: [
        closedObstacle('block', [
          { x: 102, y: -48 },
          { x: 103.5, y: -48 },
          { x: 103.5, y: -46 },
          { x: 102, y: -46 },
        ]),
      ],
      points: [makePoint('goal', 104, -47.5)],
    }
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.15 }],
      goalPointIds: ['goal'],
    })
    expect(system.grid.columns).toBe(27)
    expect(system.grid.rows).toBe(24)
    const start = { x: 101, y: -47.5 }
    const route = system.getRoute('goal', start)
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(false)
    expect(route.lengthM).toBeGreaterThan(3)
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          0.15,
        ).allowed,
      ).toBe(true)
    }
  })

  it('запрещает пересечение тонкой стены между допустимыми центрами ячеек', () => {
    const map = makeMap({
      width: 4,
      height: 4,
      obstacles: [
        openWall('wall', [
          { x: 2, y: 0 },
          { x: 2, y: 3.5 },
        ]),
      ],
      points: [makePoint('goal', 3, 2)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.05 }],
      goalPointIds: ['goal'],
    })
    const leftCenter = cellCenter(system.grid, cellIndex(system.grid, 9, 9))
    const rightCenter = cellCenter(system.grid, cellIndex(system.grid, 10, 9))
    expect(Math.abs(leftCenter.x - 1.9)).toBeLessThan(1e-9)
    expect(Math.abs(rightCenter.x - 2.1)).toBeLessThan(1e-9)
    expect(system.grid.weights[cellIndex(system.grid, 9, 9)]).toBeGreaterThan(0)
    expect(system.grid.weights[cellIndex(system.grid, 10, 9)]).toBeGreaterThan(0)
    expect(
      system.grid.transitions[cellIndex(system.grid, 9, 9)]! & (1 << 0),
    ).toBe(0)

    const route = system.getRoute('goal', { x: 1.5, y: 1.5 })
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(false)
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          0.05,
        ).allowed,
      ).toBe(true)
    }
  })

  it('не срезает заблокированный диагональный угол', () => {
    const map = makeMap({
      width: 4,
      height: 4,
      obstacles: [
        // Короткие стены проходят через ортогональные ячейки (2.1, 1.9) и (1.9, 2.1),
        // но не задевают диском ни (1.9, 1.9), ни диагональную (2.1, 2.1).
        openWall('wall-x', [
          { x: 2, y: 1.9 },
          { x: 2.2, y: 1.9 },
        ]),
        openWall('wall-y', [
          { x: 1.9, y: 2 },
          { x: 1.9, y: 2.2 },
        ]),
      ],
      points: [makePoint('goal', 1.5, 1.5)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.05 }],
      goalPointIds: ['goal'],
    })
    const source = cellIndex(system.grid, 9, 9)
    const diagonal = cellIndex(system.grid, 10, 10)
    expect(system.grid.weights[cellIndex(system.grid, 10, 9)]).toBe(0)
    expect(system.grid.weights[cellIndex(system.grid, 9, 10)]).toBe(0)
    expect(system.grid.weights[source]).toBeGreaterThan(0)
    expect(system.grid.weights[diagonal]).toBeGreaterThan(0)
    // Проход диска по самой диагонали свободен, но угол срезать нельзя.
    expect(
      checkPath(map, cellCenter(system.grid, source), cellCenter(system.grid, diagonal), 0.05).allowed,
    ).toBe(true)
    expect(system.grid.transitions[source]! & (1 << 1)).toBe(0)
  })

  it('учитывает штраф у стен относительно свободной области', () => {
    const map = makeMap({
      width: 10,
      height: 10,
      obstacles: [
        openWall('wall', [
          { x: 3, y: 2 },
          { x: 3, y: 8 },
        ]),
      ],
      points: [makePoint('goal', 8, 5)],
    })
    const system = prepareNavigation(
      {
        map,
        activeParticipants: [{ radiusM: 0.1 }],
        goalPointIds: ['goal'],
      },
      {
        wallPenaltyDistanceM: 1,
        wallPenaltyStrength: 1,
      },
    )
    // col 13 -> центр x = 2.7 (0.3 м от стены, зазор 0.2 м).
    const nearWall = cellIndex(system.grid, 13, 25)
    // col 35 -> центр x = 7.1, далеко от стены и границ.
    const farFromWall = cellIndex(system.grid, 35, 25)
    expect(system.grid.weights[nearWall]).toBeGreaterThan(1)
    expect(system.grid.weights[farFromWall]).toBeCloseTo(1, 6)
    expect(system.grid.weights[nearWall]!).toBeGreaterThan(
      system.grid.weights[farFromWall]!,
    )
  })

  it('не строит индивидуальный обход для малого агента при общем максимальном радиусе', () => {
    const map = makeMap({
      obstacles: [
        openWall('wall-lower', [
          { x: 5, y: 0 },
          { x: 5, y: 4.8 },
        ]),
        openWall('wall-upper', [
          { x: 5, y: 5.2 },
          { x: 5, y: 10 },
        ]),
      ],
      points: [makePoint('goal', 8, 5)],
    })
    const start = { x: 2, y: 5 }
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.05 }, { radiusM: 0.3 }],
      goalPointIds: ['goal'],
    })
    expect(system.maxRadiusM).toBe(0.3)
    const field = system.getField('goal')!
    expect(field.status).toBe('ready')
    expect(system.unreachableQueryCount).toBe(0)

    const route = system.getRoute('goal', start)
    expect(route.status).toBe('unreachable')
    expect(route.points).toEqual([])
    expect(system.unreachableQueryCount).toBe(1)
    expect(system.getRoute('goal', start).status).toBe('unreachable')
    expect(system.unreachableQueryCount).toBe(2)
    expect(system.getRouteLength('goal', start)).toBeNull()
    expect(system.unreachableQueryCount).toBe(3)
    system.resetCounters()
    expect(system.unreachableQueryCount).toBe(0)

    const smallOnly = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.05 }],
      goalPointIds: ['goal'],
    })
    const smallRoute = smallOnly.getRoute('goal', start)
    expect(smallRoute.status).toBe('ok')
    expect(smallRoute.direct).toBe(true)
  })

  it('помечает заблокированную цель явным статусом и считает её', () => {
    const map = makeMap({
      points: [makePoint('blocked', 0.15, 5)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['blocked'],
    })
    const field = system.getField('blocked')!
    expect(field.status).toBe('unreachable')
    expect(field.unreachableReason).toBe('goal_blocked')
    expect(field.directions).toBeNull()
    expect(system.unreachableGoalCount).toBe(1)
    expect(system.unreachableGoalIds).toEqual(['blocked'])
    const route = system.getRoute('blocked', { x: 5, y: 5 })
    expect(route.status).toBe('unreachable')
    expect(system.unreachableQueryCount).toBe(1)
  })

  it('не меняет статическое поле при запросах других агентов', () => {
    const map = makeMap({
      obstacles: [
        closedObstacle('block', [
          { x: 4, y: 4 },
          { x: 6, y: 4 },
          { x: 6, y: 6 },
          { x: 4, y: 6 },
        ]),
      ],
      points: [makePoint('goal', 8.2, 2.1)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['goal'],
    })
    const field = system.getField('goal')!
    const snapshot = new Uint8Array(field.directions!)
    expect(snapshot.some((value) => value === FLOW_DIRECTION_NONE)).toBe(true)
    for (const start of [
      { x: 1.1, y: 1.2 },
      { x: 2.3, y: 8.4 },
      { x: 8.05, y: 7.95 },
    ]) {
      system.getRoute('goal', start)
      system.sampleDirection('goal', start)
    }
    expect(Array.from(field.directions!)).toEqual(Array.from(snapshot))
  })
})
