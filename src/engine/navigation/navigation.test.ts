import { describe, expect, it } from 'vitest'
import type { Vec2 } from '@/models/common'
import type { MapEntity, MapObstacle, MapPoint } from '@/models/map'
import {
  checkPath,
  checkPosition,
  isPathAllowed,
  validateMapGeometry,
} from '@/engine/geometry'
import {
  DEFAULT_GRID_CELL_SIZE_M,
  FLOW_DIRECTION_NONE,
  NAVIGATION_SAMPLE_AGENT_TOO_SMALL,
  NAVIGATION_SAMPLE_AT_GOAL,
  NAVIGATION_SAMPLE_OK,
  NAVIGATION_SAMPLE_UNREACHABLE,
  cellCenter,
  cellIndex,
  containingCellIndex,
  estimateNavigationMemory,
  isDirectPathClear,
  prepareNavigation,
  resolveMaxActiveRadius,
  type NavigationProgress,
  type NavigationSystem,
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

function walkWithDirection(
  map: MapEntity,
  system: NavigationSystem,
  goalPointId: string,
  start: Vec2,
  radius: number,
  stepLength: number,
  limit = 8000,
): { state: 'reached' | 'blocked-step' | 'failed' | 'step-limit'; steps: number; at: Vec2 } {
  const goal = system.getField(goalPointId)!.goalPosition
  let at = { ...start }
  for (let step = 0; step < limit; step += 1) {
    if (Math.hypot(at.x - goal.x, at.y - goal.y) <= radius + 1e-9) {
      return { state: 'reached', steps: step, at }
    }
    const sample = system.sampleDirection(goalPointId, at, radius)
    if (sample.status !== 'ok') {
      return { state: 'failed', steps: step, at }
    }
    if (sample.atGoal) {
      return { state: 'reached', steps: step, at }
    }
    const length = Math.hypot(sample.direction.x, sample.direction.y)
    if (length === 0) return { state: 'failed', steps: step, at }
    const next = {
      x: at.x + sample.direction.x * stepLength,
      y: at.y + sample.direction.y * stepLength,
    }
    if (!checkPath(map, at, next, radius).allowed) {
      return { state: 'blocked-step', steps: step, at }
    }
    at = next
  }
  return { state: 'step-limit', steps: limit, at }
}

function walkBuffered(
  map: MapEntity,
  system: NavigationSystem,
  goalPointId: string,
  start: Vec2,
  radius: number,
  stepLength: number,
  limit = 8000,
): { state: 'reached' | 'blocked-step' | 'failed' | 'step-limit'; steps: number; at: Vec2 } {
  const handle = system.getGoalHandle(goalPointId)
  const goal = handle.field.goalPosition
  const output = new Float64Array(2)
  const cells = new Int32Array(1)
  let at = { ...start }
  for (let step = 0; step < limit; step += 1) {
    if (Math.hypot(at.x - goal.x, at.y - goal.y) <= radius + 1e-9) {
      return { state: 'reached', steps: step, at }
    }
    const code = handle.sampleDirectionInto(
      at.x,
      at.y,
      radius,
      output,
      0,
      cells,
    )
    if (code === NAVIGATION_SAMPLE_AT_GOAL) {
      return { state: 'reached', steps: step, at }
    }
    if (code !== NAVIGATION_SAMPLE_OK) {
      return { state: 'failed', steps: step, at }
    }
    const next = {
      x: at.x + output[0]! * stepLength,
      y: at.y + output[1]! * stepLength,
    }
    if (!checkPath(map, at, next, radius).allowed) {
      return { state: 'blocked-step', steps: step, at }
    }
    at = next
  }
  return { state: 'step-limit', steps: limit, at }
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

  it('находит безопасный подход к двери у границы и не считает её заблокированной', () => {
    const map = makeMap({
      points: [makePoint('boundary', 0.15, 5)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['boundary'],
    })
    const field = system.getField('boundary')!
    expect(field.status).toBe('ready')
    expect(field.approachPoint).not.toBeNull()
    expect(field.approachDistanceM).toBeLessThanOrEqual(0.2)
    expect(
      checkPosition(map, field.approachPoint!, 0.2).allowed,
    ).toBe(true)
    const route = system.getRoute('boundary', { x: 5, y: 5 }, 0.2)
    expect(route.status).toBe('ok')
    expect(route.reason).toBeNull()
    const last = route.points[route.points.length - 1]!
    expect(
      Math.hypot(last.x - 0.15, last.y - 5),
    ).toBeLessThanOrEqual(0.2 + 1e-9)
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
    const walk = walkWithDirection(
      map,
      system,
      'boundary',
      { x: 5, y: 5 },
      0.2,
      0.05,
    )
    expect(walk.state).toBe('reached')
  })

  it('помечает цель без подхода с общим радиусом диагностикой и считает её', () => {
    const map = makeMap({
      obstacles: [
        openWall('lower', [
          { x: 0, y: 4.8 },
          { x: 10, y: 4.8 },
        ]),
        openWall('upper', [
          { x: 0, y: 5.2 },
          { x: 10, y: 5.2 },
        ]),
      ],
      points: [makePoint('blocked', 5, 5)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.3 }],
      goalPointIds: ['blocked'],
    })
    const field = system.getField('blocked')!
    expect(field.status).toBe('unreachable')
    expect(field.unreachableReason).toBe('no_approach_point')
    expect(field.approachPoint).toBeNull()
    expect(field.directions).toBeNull()
    expect(system.unreachableGoalCount).toBe(1)
    expect(system.unreachableGoalIds).toEqual(['blocked'])
    const route = system.getRoute('blocked', { x: 5, y: 2 }, 0.3)
    expect(route.status).toBe('unreachable')
    expect(route.reason).toBe('no_approach_point')
    expect(system.unreachableQueryCount).toBe(1)
    const sample = system.sampleDirection('blocked', { x: 5, y: 2 }, 0.3)
    expect(sample.status).toBe('unreachable')
    expect(sample.reason).toBe('no_approach_point')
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

describe('регрессии ревью: движение, дверь, якоря и границы', () => {
  it('проводит агента вокруг конца стены без застревания и прохода сквозь стену', () => {
    for (const radius of [0.2, 0.25, 0.3, 0.35]) {
      const map = makeMap({
        obstacles: [
          openWall('wall', [
            { x: 5, y: 0 },
            { x: 5, y: 5.09 },
          ]),
        ],
        points: [makePoint('door', 2.07, 2.13)],
      })
      expect(validateMapGeometry(map).valid).toBe(true)
      const system = prepareNavigation({
        map,
        activeParticipants: [{ radiusM: radius }],
        goalPointIds: ['door'],
      })
      const start = { x: 5 + radius + 0.005, y: 2.1 }
      const route = system.getRoute('door', start, radius)
      expect(route.status).toBe('ok')
      for (let index = 1; index < route.points.length; index += 1) {
        expect(
          checkPath(
            map,
            route.points[index - 1]!,
            route.points[index]!,
            radius,
          ).allowed,
        ).toBe(true)
      }
      for (const step of [0.05, 0.02, 0.005]) {
        const walk = walkWithDirection(
          map,
          system,
          'door',
          start,
          radius,
          step,
        )
        expect(walk.state, `r=${radius}, step=${step}`).toBe('reached')
      }
      const buffered = walkBuffered(
        map,
        system,
        'door',
        start,
        radius,
        0.02,
      )
      expect(buffered.state).toBe('reached')
    }
  })

  it('единообразно находит допустимый якорь вне центров для направления и маршрута', () => {
    const map = makeMap({
      obstacles: [
        openWall('wall', [
          { x: 0.52, y: 0 },
          { x: 0.52, y: 4 },
        ]),
      ],
      points: [makePoint('door', 7, 2)],
    })
    expect(validateMapGeometry(map).valid).toBe(true)
    const start = { x: 0.26, y: 3.82 }
    const radius = 0.24
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: radius }],
      goalPointIds: ['door'],
    })
    const route = system.getRoute('door', start, radius)
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(false)
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          radius,
        ).allowed,
      ).toBe(true)
    }
    const sample = system.sampleDirection('door', start, radius)
    expect(sample.status).toBe('ok')
    expect(Math.hypot(sample.direction.x, sample.direction.y)).toBeCloseTo(
      1,
      10,
    )
    for (const step of [0.05, 0.02]) {
      const walk = walkWithDirection(
        map,
        system,
        'door',
        start,
        radius,
        step,
      )
      expect(walk.state, `step=${step}`).toBe('reached')
    }
    expect(
      walkBuffered(map, system, 'door', start, radius, 0.02).state,
    ).toBe('reached')
  })

  it('достигает дверь внутри диска фактического агента у стены и различает радиусы', () => {
    const map = makeMap({
      obstacles: [
        openWall('wall', [
          { x: 5, y: 0 },
          { x: 5, y: 8 },
        ]),
      ],
      points: [makePoint('door', 4.9, 3.04)],
    })
    const radius = 0.2
    const start = { x: 3, y: 3.04 }
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: radius }],
      goalPointIds: ['door'],
    })
    const field = system.getField('door')!
    expect(field.status).toBe('ready')
    expect(field.approachPoint).not.toBeNull()
    expect(field.approachDistanceM).toBeGreaterThan(0)
    expect(field.approachDistanceM).toBeLessThanOrEqual(radius)
    expect(
      checkPosition(map, field.approachPoint!, radius).allowed,
    ).toBe(true)

    const route = system.getRoute('door', start, radius)
    expect(route.status).toBe('ok')
    expect(route.reason).toBeNull()
    const last = route.points[route.points.length - 1]!
    expect(Math.hypot(last.x - 4.9, last.y - 3.04)).toBeLessThanOrEqual(
      radius + 1e-9,
    )
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          radius,
        ).allowed,
      ).toBe(true)
    }
    for (const step of [0.05, 0.02, 0.005]) {
      const walk = walkWithDirection(
        map,
        system,
        'door',
        start,
        radius,
        step,
      )
      expect(walk.state, `step=${step}`).toBe('reached')
    }
    expect(
      walkBuffered(map, system, 'door', start, radius, 0.02).state,
    ).toBe('reached')

    const witness = { x: 4.75, y: 3.04 }
    const largeSample = system.sampleDirection('door', witness, 0.2)
    expect(largeSample.status).toBe('ok')
    expect(largeSample.atGoal).toBe(true)
    expect(largeSample.direction).toEqual({ x: 0, y: 0 })

    const smallSample = system.sampleDirection('door', witness, 0.1)
    expect(smallSample.status).toBe('unreachable')
    expect(smallSample.atGoal).toBe(false)
    expect(smallSample.reason).toBe('agent_too_small_for_common_approach')
    const smallRoute = system.getRoute('door', start, 0.1)
    expect(smallRoute.status).toBe('unreachable')
    expect(smallRoute.reason).toBe('agent_too_small_for_common_approach')
    expect(system.getRouteLength('door', start, 0.1)).toBeNull()

    // Маленький агент уже физически накрывает дверь, даже если центр вне общей зоны.
    const covered = system.sampleDirection(
      'door',
      { x: 4.82, y: 3.04 },
      0.1,
    )
    expect(covered.status).toBe('ok')
    expect(covered.atGoal).toBe(true)

    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(
        witness.x,
        witness.y,
        0.2,
        output,
      ),
    ).toBe(NAVIGATION_SAMPLE_AT_GOAL)
    expect(
      handle.sampleDirectionInto(
        witness.x,
        witness.y,
        0.1,
        output,
      ),
    ).toBe(NAVIGATION_SAMPLE_AGENT_TOO_SMALL)
  })

  it('не выставляет ложный atGoal малому агенту у доступной двери', () => {
    const map = makeMap({
      obstacles: [
        openWall('wall', [
          { x: 5, y: 0 },
          { x: 5, y: 8 },
        ]),
      ],
      points: [makePoint('door', 4.76, 3.04)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['door'],
    })
    const witness = { x: 4.61, y: 3.04 }
    const large = system.sampleDirection('door', witness, 0.2)
    expect(large.status).toBe('ok')
    expect(large.atGoal).toBe(true)
    const small = system.sampleDirection('door', witness, 0.1)
    expect(small.status).toBe('ok')
    expect(small.atGoal).toBe(false)
    expect(Math.hypot(small.direction.x, small.direction.y)).toBeCloseTo(
      1,
      10,
    )
    const route = system.getRoute('door', { x: 3, y: 3.04 }, 0.1)
    expect(route.status).toBe('ok')
    expect(route.points[route.points.length - 1]).toEqual({
      x: 4.76,
      y: 3.04,
    })
    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(
        witness.x,
        witness.y,
        0.2,
        output,
      ),
    ).toBe(NAVIGATION_SAMPLE_AT_GOAL)
    expect(
      handle.sampleDirectionInto(
        witness.x,
        witness.y,
        0.1,
        output,
      ),
    ).toBe(NAVIGATION_SAMPLE_OK)
    expect(
      walkBuffered(map, system, 'door', { x: 3, y: 3.04 }, 0.2, 0.02)
        .state,
    ).toBe('reached')
  })

  it('возвращает прямой путь без свободных центров ячеек, не обходя общий радиус', () => {
    const map = makeMap({
      width: 0.49,
      height: 4,
      points: [makePoint('door', 0.25, 3)],
    })
    expect(validateMapGeometry(map).valid).toBe(true)
    const start = { x: 0.25, y: 1 }
    const radius = 0.23
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: radius }],
      goalPointIds: ['door'],
    })
    const field = system.getField('door')!
    expect(field.status).toBe('unreachable')
    expect(field.unreachableReason).toBe('no_anchor_cell')
    expect(isDirectPathClear(map, start, { x: 0.25, y: 3 }, radius)).toBe(
      true,
    )
    const route = system.getRoute('door', start, radius)
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(true)
    expect(route.lengthM).toBeCloseTo(2, 10)
    expect(route.points).toEqual([
      start,
      { x: 0.25, y: 3 },
    ])
    for (let index = 1; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          radius,
        ).allowed,
      ).toBe(true)
    }
    const sample = system.sampleDirection('door', start, radius)
    expect(sample.status).toBe('ok')
    expect(sample.direction.y).toBeCloseTo(1, 10)
    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(
        start.x,
        start.y,
        radius,
        output,
      ),
    ).toBe(NAVIGATION_SAMPLE_OK)
    expect(output[1]).toBeCloseTo(1, 10)
    for (const step of [0.05, 0.02]) {
      expect(
        walkWithDirection(map, system, 'door', start, radius, step).state,
      ).toBe('reached')
      expect(
        walkBuffered(map, system, 'door', start, radius, step).state,
      ).toBe('reached')
    }
  })

  it('сразу отклоняет невозможный огромный радиус и не зависает', () => {
    for (const withWall of [false, true]) {
      const map = makeMap({
        obstacles: withWall
          ? [
              openWall('wall', [
                { x: 5, y: 0 },
                { x: 5, y: 5 },
              ]),
            ]
          : [],
        points: [makePoint('door', 8, 2)],
      })
      const startedAt = performance.now()
      expect(() =>
        prepareNavigation({
          map,
          activeParticipants: [{ radiusM: 1e16 }],
          goalPointIds: ['door'],
        }),
      ).toThrow(RangeError)
      expect(performance.now() - startedAt).toBeLessThan(1000)
    }
    const map = makeMap({ points: [makePoint('door', 8, 2)] })
    expect(() =>
      prepareNavigation({
        map,
        activeParticipants: [{ radiusM: 5 }],
        goalPointIds: ['door'],
      }),
    ).toThrow(RangeError)
  })

  it('буферный API пишет направления со смещением и проверяет аргументы', () => {
    const map = makeMap({
      points: [makePoint('goal', 8.2, 4.3)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }],
      goalPointIds: ['goal'],
    })
    const handle = system.getGoalHandle('goal')
    expect(handle.goalPointId).toBe('goal')
    expect(handle.field).toBe(system.getField('goal'))
    expect(handle.approachPoint).toEqual({ x: 8.2, y: 4.3 })
    expect(handle.approachDistanceM).toBe(0)

    const output = new Float32Array(4)
    const cells = new Int32Array(2)
    const first = system.sampleDirectionInto(
      'goal',
      1.1,
      2.2,
      0.2,
      output,
      0,
      cells,
    )
    expect(first).toBe(NAVIGATION_SAMPLE_OK)
    const sample = system.sampleDirection('goal', { x: 1.1, y: 2.2 }, 0.2)
    expect(sample.status).toBe('ok')
    expect(output[0]).toBeCloseTo(sample.direction.x, 5)
    expect(output[1]).toBeCloseTo(sample.direction.y, 5)
    expect(cells[0]).toBe(sample.cellIndex)
    const firstX = output[0]
    const firstY = output[1]

    const second = handle.sampleDirectionInto(5.2, 3.1, 0.2, output, 1, cells)
    expect(second).toBe(NAVIGATION_SAMPLE_OK)
    expect(output[0]).toBe(firstX)
    expect(output[1]).toBe(firstY)
    expect(output[2]).toBeCloseTo(
      system.sampleDirection('goal', { x: 5.2, y: 3.1 }, 0.2).direction.x,
      5,
    )
    expect(output[3]).toBeCloseTo(
      system.sampleDirection('goal', { x: 5.2, y: 3.1 }, 0.2).direction.y,
      5,
    )
    expect(typeof cells[1]).toBe('number')

    expect(() =>
      handle.sampleDirectionInto(1, 1, 0.2, output, -1),
    ).toThrow(RangeError)
    expect(() =>
      handle.sampleDirectionInto(1, 1, 0.2, new Float32Array(1)),
    ).toThrow(RangeError)
    expect(() =>
      handle.sampleDirectionInto(1, 1, 0.2, output, 2, cells),
    ).toThrow(RangeError)
    expect(() =>
      handle.sampleDirectionInto(1, 1, -1, output),
    ).toThrow(RangeError)
    expect(() => system.getGoalHandle('missing')).toThrow(RangeError)

    const started = system.sampleDirectionInto(
      'goal',
      Number.NaN,
      1,
      0.2,
      output,
    )
    expect(started).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
    expect(output[0]).toBe(0)
    expect(output[1]).toBe(0)
  })

  it('возвращает малый диск из полосы вне общего поля к достижимому якорю и проходит реплей', () => {
    const map = makeMap({
      width: 15,
      height: 15,
      obstacles: [
        openWall('wall', [
          { x: 5, y: 1 },
          { x: 5, y: 14 },
        ]),
      ],
      points: [makePoint('door', 4.35, 12)],
    })
    expect(validateMapGeometry(map).valid).toBe(true)
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }, { radiusM: 0.5 }],
      goalPointIds: ['door'],
    })
    expect(system.maxRadiusM).toBe(0.5)
    const commonRadius = 0.5
    const smallRadius = 0.2
    const pushed = { x: 4.50738, y: 5 }
    expect(checkPosition(map, pushed, smallRadius).allowed).toBe(true)
    expect(checkPosition(map, pushed, commonRadius).allowed).toBe(false)

    const sample = system.sampleDirection('door', pushed, smallRadius)
    expect(sample.status).toBe('ok')
    expect(sample.reason).toBeNull()
    expect(Math.hypot(sample.direction.x, sample.direction.y)).toBeCloseTo(
      1,
      10,
    )
    const route = system.getRoute('door', pushed, smallRadius)
    expect(route.status).toBe('ok')
    expect(route.reason).toBeNull()
    expect(route.points[0]).toEqual(pushed)
    expect(
      checkPath(
        map,
        route.points[0]!,
        route.points[1]!,
        smallRadius,
      ).allowed,
    ).toBe(true)
    for (let index = 2; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          commonRadius,
        ).allowed,
      ).toBe(true)
    }
    expect(route.lengthM).toBeGreaterThan(0)

    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    const cells = new Int32Array(1)
    expect(
      handle.sampleDirectionInto(
        pushed.x,
        pushed.y,
        smallRadius,
        output,
        0,
        cells,
      ),
    ).toBe(NAVIGATION_SAMPLE_OK)
    expect(output[0]).toBeCloseTo(sample.direction.x, 10)
    expect(output[1]).toBeCloseTo(sample.direction.y, 10)

    // Реплей: внешнее смещение к стене, затем движение только по направлению.
    let at = { x: 4.35, y: 5 }
    for (let tick = 0; tick <= 30; tick += 1) {
      const sampleTick = system.sampleDirection('door', at, smallRadius)
      expect(sampleTick.status).toBe('ok')
      at = {
        x: 4.35 + (0.15738 * tick) / 30,
        y: 5,
      }
    }
    const stepLength = 1.5 / 30
    let reached = false
    let zeroSteps = 0
    for (let tick = 0; tick < 800; tick += 1) {
      if (
        Math.hypot(at.x - 4.35, at.y - 12) <= smallRadius + 1e-9
      ) {
        reached = true
        break
      }
      const nextSample = system.sampleDirection('door', at, smallRadius)
      expect(nextSample.status).toBe('ok')
      expect(nextSample.atGoal).toBe(false)
      if (
        Math.hypot(nextSample.direction.x, nextSample.direction.y) < 1e-9
      ) {
        zeroSteps += 1
        break
      }
      const next = {
        x: at.x + nextSample.direction.x * stepLength,
        y: at.y + nextSample.direction.y * stepLength,
      }
      expect(
        checkPath(map, at, next, smallRadius).allowed,
      ).toBe(true)
      at = next
    }
    expect(zeroSteps).toBe(0)
    expect(reached).toBe(true)

    const nearDoor = { x: 4.35, y: 11.85 }
    expect(
      system.sampleDirection('door', nearDoor, 0.2).atGoal,
    ).toBe(true)
    expect(
      system.sampleDirection('door', nearDoor, 0.1).atGoal,
    ).toBe(false)
  })

  it('не использует локальное возвращение для обхода узкого коридора', () => {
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
      points: [makePoint('door', 8, 5)],
    })
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.05 }, { radiusM: 0.3 }],
      goalPointIds: ['door'],
    })
    for (const position of [
      { x: 2, y: 5 },
      { x: 4.8, y: 5 },
      { x: 5, y: 5 },
    ]) {
      expect(checkPosition(map, position, 0.05).allowed).toBe(true)
      const sample = system.sampleDirection('door', position, 0.05)
      expect(sample.status, JSON.stringify(position)).toBe('unreachable')
      const route = system.getRoute('door', position, 0.05)
      expect(route.status, JSON.stringify(position)).toBe('unreachable')
      const handle = system.getGoalHandle('door')
      const output = new Float64Array(2)
      expect(
        handle.sampleDirectionInto(
          position.x,
          position.y,
          0.05,
          output,
        ),
      ).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
    }
  })

  it('не пропускает малый диск через проём 0,35 м при общем диаметре 0,40 м', () => {
    const map = makeMap({
      width: 3,
      height: 3,
      obstacles: [
        openWall('lower', [
          { x: 1.45, y: 0 },
          { x: 1.45, y: 1.215 },
        ]),
        openWall('upper', [
          { x: 1.45, y: 1.565 },
          { x: 1.45, y: 3 },
        ]),
      ],
      points: [makePoint('door', 2.4, 1.39)],
    })
    expect(validateMapGeometry(map).valid).toBe(true)
    const small = 0.15
    const common = 0.2
    const before = { x: 0.65, y: 1.39 }
    const start = { x: 1.44, y: 1.39 }
    expect(checkPath(map, before, start, small).allowed).toBe(true)
    expect(checkPosition(map, start, common).allowed).toBe(false)
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: small }, { radiusM: common }],
      goalPointIds: ['door'],
    })
    expect(system.getRoute('door', before, small).status).toBe('unreachable')
    const route = system.getRoute('door', start, small)
    expect(route.status).toBe('unreachable')
    expect(route.reason).toBe('no_local_anchor')
    const sample = system.sampleDirection('door', start, small)
    expect(sample.status).toBe('unreachable')
    expect(sample.reason).toBe('no_local_anchor')
    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(
        start.x,
        start.y,
        small,
        output,
      ),
    ).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
    expect(output[0]).toBe(0)
    expect(output[1]).toBe(0)
  })

  it('не блокирует возврат недостижимой ячейкой за сплошной стеной', () => {
    const map = makeMap({
      obstacles: [
        openWall('divider', [
          { x: 5.09, y: 0 },
          { x: 5.09, y: 10 },
        ]),
      ],
      points: [makePoint('door', 3, 8)],
    })
    expect(validateMapGeometry(map).valid).toBe(true)
    const small = 0.05
    const common = 0.3
    const pushed = { x: 5.03, y: 5 }
    const anchor = { x: 4.7, y: 5.1 }
    const other = { x: 5.5, y: 5.1 }
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: small }, { radiusM: common }],
      goalPointIds: ['door'],
    })
    const field = system.getField('door')!
    const anchorIndex = containingCellIndex(system.grid, anchor)
    const otherIndex = containingCellIndex(system.grid, other)
    expect(system.grid.weights[anchorIndex]).toBeGreaterThan(0)
    expect(field.directions![anchorIndex]).not.toBe(FLOW_DIRECTION_NONE)
    expect(system.grid.weights[otherIndex]).toBeGreaterThan(0)
    expect(field.directions![otherIndex]).toBe(FLOW_DIRECTION_NONE)
    expect(checkPath(map, pushed, other, small).allowed).toBe(false)

    const sample = system.sampleDirection('door', pushed, small)
    expect(sample.status).toBe('ok')
    expect(Math.hypot(sample.direction.x, sample.direction.y)).toBeCloseTo(
      1,
      10,
    )
    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(pushed.x, pushed.y, small, output),
    ).toBe(NAVIGATION_SAMPLE_OK)
    expect(output[0]).toBeCloseTo(sample.direction.x, 10)
    expect(output[1]).toBeCloseTo(sample.direction.y, 10)

    const route = system.getRoute('door', pushed, small)
    expect(route.status).toBe('ok')
    expect(
      checkPath(map, route.points[0]!, route.points[1]!, small).allowed,
    ).toBe(true)
    for (let index = 2; index < route.points.length; index += 1) {
      expect(
        checkPath(
          map,
          route.points[index - 1]!,
          route.points[index]!,
          common,
        ).allowed,
      ).toBe(true)
    }
    expect(
      walkWithDirection(map, system, 'door', pushed, small, 0.02).state,
    ).toBe('reached')
  })

  it('подтверждает доступность двери по всей области подхода и без центров сетки', () => {
    // 0,2005 м до двери при общем радиусе 0,35 и фактическом 0,201.
    const mixedMap = makeMap({
      obstacles: [
        openWall('wall', [
          { x: 5, y: 0 },
          { x: 5, y: 8 },
        ]),
      ],
      points: [makePoint('door', 4.85, 3.04)],
    })
    const mixed = prepareNavigation({
      map: mixedMap,
      activeParticipants: [{ radiusM: 0.201 }, { radiusM: 0.35 }],
      goalPointIds: ['door'],
    })
    const mixedField = mixed.getField('door')!
    expect(mixedField.status).toBe('ready')
    expect(mixedField.approachPoint).not.toBeNull()
    expect(mixedField.approachDistanceM).toBeLessThanOrEqual(0.2005)
    const mixedStart = { x: 3, y: 3.04 }
    const mixedWitness = { x: 4.6495, y: 3.04 }
    expect(
      checkPath(mixedMap, mixedStart, mixedWitness, 0.35).allowed,
    ).toBe(true)
    expect(mixed.getRoute('door', mixedStart, 0.201).status).toBe('ok')
    expect(mixed.sampleDirection('door', mixedStart, 0.201).status).toBe(
      'ok',
    )
    const mixedWitnessSample = mixed.sampleDirection(
      'door',
      mixedWitness,
      0.201,
    )
    expect(mixedWitnessSample.status).toBe('ok')
    expect(mixedWitnessSample.atGoal).toBe(true)

    // Узкая карта без допустимых центров сетки: дверь у границы.
    const narrowMap = makeMap({
      width: 0.49,
      height: 4,
      points: [makePoint('door', 0.1, 3)],
    })
    expect(validateMapGeometry(narrowMap).valid).toBe(true)
    const narrowRadius = 0.23
    const narrowStart = { x: 0.25, y: 1 }
    const narrowWitness = { x: 0.25, y: 3 }
    const narrow = prepareNavigation({
      map: narrowMap,
      activeParticipants: [{ radiusM: narrowRadius }],
      goalPointIds: ['door'],
    })
    const narrowField = narrow.getField('door')!
    expect(narrowField.status).toBe('unreachable')
    expect(narrowField.unreachableReason).toBe('no_anchor_cell')
    expect(narrowField.approachPoint).not.toBeNull()
    expect(narrowField.approachDistanceM).toBeLessThanOrEqual(0.23)
    const narrowRoute = narrow.getRoute(
      'door',
      narrowStart,
      narrowRadius,
    )
    expect(narrowRoute.status).toBe('ok')
    expect(narrowRoute.direct).toBe(true)
    expect(
      narrow.sampleDirection('door', narrowStart, narrowRadius).status,
    ).toBe('ok')
    const narrowWitnessSample = narrow.sampleDirection(
      'door',
      narrowWitness,
      narrowRadius,
    )
    expect(narrowWitnessSample.status).toBe('ok')
    expect(narrowWitnessSample.atGoal).toBe(true)
    expect(
      walkWithDirection(
        narrowMap,
        narrow,
        'door',
        narrowStart,
        narrowRadius,
        0.02,
      ).state,
    ).toBe('reached')
  })

  it('проверяет допустимость позы до atGoal и единообразно отклоняет координаты', () => {
    const map = makeMap({
      obstacles: [
        openWall('wall', [
          { x: 5, y: 0 },
          { x: 5, y: 8 },
        ]),
      ],
      points: [makePoint('door', 4.9, 3.04)],
    })
    const radius = 0.2
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: radius }],
      goalPointIds: ['door'],
    })
    const validPose = { x: 4.75, y: 3.04 }
    const validSample = system.sampleDirection('door', validPose, radius)
    expect(validSample.status).toBe('ok')
    expect(validSample.atGoal).toBe(true)
    const validRoute = system.getRoute('door', validPose, radius)
    expect(validRoute.status).toBe('ok')
    expect(validRoute.lengthM).toBe(0)
    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(
        validPose.x,
        validPose.y,
        radius,
        output,
      ),
    ).toBe(NAVIGATION_SAMPLE_AT_GOAL)

    for (const position of [
      { x: 4.95, y: 3.04 },
      { x: 5, y: 3.04 },
      { x: 5.05, y: 3.04 },
    ]) {
      expect(checkPosition(map, position, radius).allowed).toBe(false)
      const sample = system.sampleDirection('door', position, radius)
      expect(sample.status).toBe('unreachable')
      expect(sample.atGoal).toBe(false)
      expect(sample.reason).toBe('position_blocked')
      expect(
        handle.sampleDirectionInto(
          position.x,
          position.y,
          radius,
          output,
        ),
      ).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
      expect(output[0]).toBe(0)
      expect(output[1]).toBe(0)
      const route = system.getRoute('door', position, radius)
      expect(route.status).toBe('unreachable')
      expect(route.reason).toBe('position_blocked')
    }

    for (const position of [
      { x: Number.NaN, y: 1 },
      { x: Number.POSITIVE_INFINITY, y: 1 },
      { x: 1e101, y: 1 },
      { x: -1e101, y: 1 },
    ]) {
      const sample = system.sampleDirection('door', position, radius)
      expect(sample.status).toBe('unreachable')
      expect(sample.atGoal).toBe(false)
      expect(
        handle.sampleDirectionInto(
          position.x,
          position.y,
          radius,
          output,
        ),
      ).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
      expect(output[0]).toBe(0)
      expect(output[1]).toBe(0)
    }

    const hugeMap: MapEntity = {
      id: 'huge',
      name: 'Huge',
      bounds: { x: 9.9e99, y: 0, width: 1e98, height: 1e98 },
      obstacles: [],
      points: [makePoint('door', 9.999e99, 5e97)],
    }
    const hugeRadius = 2e96
    const huge = prepareNavigation({
      map: hugeMap,
      activeParticipants: [{ radiusM: hugeRadius }],
      goalPointIds: ['door'],
    }, { cellSizeM: 1e97 })
    const unsupported = { x: 1.00001e100, y: 5e97 }
    const hugeSample = huge.sampleDirection('door', unsupported, hugeRadius)
    expect(hugeSample.status).toBe('unreachable')
    expect(hugeSample.reason).toBe('position_blocked')
    const hugeOut = new Float64Array(2)
    expect(
      huge.getGoalHandle('door').sampleDirectionInto(
        unsupported.x,
        unsupported.y,
        hugeRadius,
        hugeOut,
      ),
    ).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
    expect(
      huge.getRoute('door', unsupported, hugeRadius).status,
    ).toBe('unreachable')
  })

  it('не блокирует возврат у сплошной стены из-за несвязной компоненты рядом', () => {
    const radiusSmall = 0.08
    const radiusCommon = 0.5
    const band = { x: 4.86, y: 5.1 }
    const left = { x: 4.3, y: 5.1 }
    const right = { x: 5.5, y: 5.1 }
    const makeScenario = (wallEnd: number): MapEntity => ({
      id: 'delta',
      name: 'delta',
      bounds: { x: 0, y: 0, width: 16, height: 12 },
      obstacles: [
        openWall('wall', [
          { x: 4.97, y: 0 },
          { x: 4.97, y: wallEnd },
        ]),
      ],
      points: [makePoint('door', 3, 9)],
    })
    const divided = makeScenario(12)
    expect(checkPosition(divided, band, radiusCommon).allowed).toBe(false)
    expect(checkPosition(divided, right, radiusCommon).allowed).toBe(true)
    expect(checkPath(divided, band, left, radiusSmall).allowed).toBe(true)
    expect(checkPath(divided, left, { x: 3, y: 9 }, radiusCommon).allowed).toBe(
      true,
    )
    expect(checkPath(divided, band, right, radiusSmall).allowed).toBe(false)
    const dividedNav = prepareNavigation({
      map: divided,
      activeParticipants: [
        { radiusM: radiusSmall },
        { radiusM: radiusCommon },
      ],
      goalPointIds: ['door'],
    })
    expect(
      dividedNav.sampleDirection('door', { x: 4.44, y: 5.1 }, radiusSmall)
        .status,
    ).toBe('ok')
    expect(
      dividedNav.sampleDirection('door', right, radiusCommon).status,
    ).toBe('unreachable')
    const bandSample = dividedNav.sampleDirection(
      'door',
      band,
      radiusSmall,
    )
    expect(bandSample.status).toBe('ok')
    expect(Math.hypot(bandSample.direction.x, bandSample.direction.y)).toBeCloseTo(
      1,
      10,
    )
    const bandRoute = dividedNav.getRoute('door', band, radiusSmall)
    expect(bandRoute.status).toBe('ok')
    expect(
      checkPath(
        divided,
        bandRoute.points[0]!,
        bandRoute.points[1]!,
        radiusSmall,
      ).allowed,
    ).toBe(true)
    for (let index = 2; index < bandRoute.points.length; index += 1) {
      expect(
        checkPath(
          divided,
          bandRoute.points[index - 1]!,
          bandRoute.points[index]!,
          radiusCommon,
        ).allowed,
      ).toBe(true)
    }
    const replay = walkWithDirection(
      divided,
      dividedNav,
      'door',
      band,
      radiusSmall,
      0.02,
    )
    expect(replay.state).toBe('reached')

    // Контроль: при проёме у дальнего конца та же правая точка достижима.
    const opening = makeScenario(10)
    const openingNav = prepareNavigation({
      map: opening,
      activeParticipants: [
        { radiusM: radiusSmall },
        { radiusM: radiusCommon },
      ],
      goalPointIds: ['door'],
    })
    expect(
      openingNav.sampleDirection('door', right, radiusCommon).status,
    ).toBe('ok')
  })

  it('находит ближайший подход к двери в каждом углу пустой карты и без сетки', () => {
    const cornerDoor = { x: 0.028345196745180656, y: 0.21214794146222027 }
    const radius = 0.35
    const corners = [
      { flipX: false, flipY: false },
      { flipX: true, flipY: false },
      { flipX: false, flipY: true },
      { flipX: true, flipY: true },
    ]
    for (const corner of corners) {
      const mapPoint = (value: { x: number; y: number }): Vec2 => ({
        x: corner.flipX ? 10 - value.x : value.x,
        y: corner.flipY ? 10 - value.y : value.y,
      })
      const door = mapPoint(cornerDoor)
      const start = mapPoint({ x: 0.7, y: 0.5 })
      const witness = mapPoint({ x: 0.350002, y: 0.350002 })
      const map = makeMap({ points: [makePoint('door', door.x, door.y)] })
      expect(validateMapGeometry(map).valid).toBe(true)
      expect(
        Math.hypot(witness.x - door.x, witness.y - door.y),
      ).toBeLessThanOrEqual(radius)
      expect(checkPosition(map, witness, radius).allowed).toBe(true)
      expect(checkPath(map, start, witness, radius).allowed).toBe(true)
      const system = prepareNavigation({
        map,
        activeParticipants: [{ radiusM: radius }],
        goalPointIds: ['door'],
      })
      const field = system.getField('door')!
      expect(field.status).toBe('ready')
      expect(field.approachPoint).not.toBeNull()
      const approach = field.approachPoint!
      const expectedCorner = mapPoint({ x: 0.350001024, y: 0.350001024 })
      expect(approach.x).toBeCloseTo(expectedCorner.x, 5)
      expect(approach.y).toBeCloseTo(expectedCorner.y, 5)

      const sample = system.sampleDirection('door', start, radius)
      expect(sample.status).toBe('ok')
      const route = system.getRoute('door', start, radius)
      expect(route.status).toBe('ok')
      expect(route.direct).toBe(true)
      expect(route.points.length).toBeGreaterThanOrEqual(2)
      for (let index = 1; index < route.points.length; index += 1) {
        expect(
          checkPath(
            map,
            route.points[index - 1]!,
            route.points[index]!,
            radius,
          ).allowed,
        ).toBe(true)
      }
      const witnessSample = system.sampleDirection('door', witness, radius)
      expect(witnessSample.status).toBe('ok')
      expect(witnessSample.atGoal).toBe(true)
      const handle = system.getGoalHandle('door')
      const output = new Float64Array(2)
      expect(
        handle.sampleDirectionInto(start.x, start.y, radius, output),
      ).toBe(NAVIGATION_SAMPLE_OK)
      expect(output[0]).toBeCloseTo(sample.direction.x, 10)
      expect(output[1]).toBeCloseTo(sample.direction.y, 10)
    }
  })

  it('не пропускает малый диск через проём 0,35 при серии смещений и разных сетках', () => {
    const small = 0.15
    const common = 0.2
    const wallX = 1.32
    const mid = 1.5
    const half = 0.175
    const map = makeMap({
      width: 3,
      height: 3,
      obstacles: [
        openWall('lower', [
          { x: wallX, y: 0 },
          { x: wallX, y: mid - half },
        ]),
        openWall('upper', [
          { x: wallX, y: mid + half },
          { x: wallX, y: 3 },
        ]),
      ],
      points: [makePoint('door', 2.4, mid)],
    })
    expect(validateMapGeometry(map).valid).toBe(true)
    const leftStatuses = new Set<string>()
    for (const cellSizeM of [0.2, 0.25]) {
      const system = prepareNavigation(
        {
          map,
          activeParticipants: [
            { radiusM: small },
            { radiusM: common },
          ],
          goalPointIds: ['door'],
        },
        { cellSizeM },
      )
      for (const offset of [0.001, 0.03, 0.08]) {
        for (const factor of [-0.9, 0, 0.9]) {
          for (const side of [-1, 1]) {
            const start = {
              x: wallX + side * offset,
              y: mid + (half - small) * factor,
            }
            if (!checkPosition(map, start, small).allowed) continue
            if (checkPosition(map, start, common).allowed) continue
            const sample = system.sampleDirection('door', start, small)
            const route = system.getRoute('door', start, small)
            const handle = system.getGoalHandle('door')
            const output = new Float64Array(2)
            const bufferCode = handle.sampleDirectionInto(
              start.x,
              start.y,
              small,
              output,
            )
            if (side < 0) {
              leftStatuses.add(sample.status)
              expect(sample.status).toBe('unreachable')
              expect(route.status).toBe('unreachable')
              expect(bufferCode).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
            } else {
              // Справа та же полоса ведёт обратно в свою достижимую часть поля.
              if (sample.status === 'ok') {
                expect(route.status).toBe('ok')
                expect(route.points[1]?.x).toBeGreaterThan(wallX)
                expect(sample.direction.x).toBeGreaterThan(0)
                expect(bufferCode).toBe(NAVIGATION_SAMPLE_OK)
              }
            }
          }
        }
      }
    }
    expect(leftStatuses.size).toBeGreaterThan(0)
  })

  it('не отклоняет допустимую позицию у смещённой границы из-за округления', () => {
    const left = 1e15
    const radius = 0.2
    const map: MapEntity = {
      id: 'translated',
      name: 'translated',
      bounds: { x: left, y: 0, width: 10, height: 10 },
      obstacles: [],
      points: [makePoint('door', left + 5, 7)],
    }
    const start = { x: left + 0.25, y: 2 }
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: radius }],
      goalPointIds: ['door'],
    })
    const sample = system.sampleDirection('door', start, radius)
    expect(sample.status).toBe('ok')
    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(start.x, start.y, radius, output),
    ).toBe(NAVIGATION_SAMPLE_OK)
    const route = system.getRoute('door', start, radius)
    expect(route.status).toBe('ok')
    expect(route.direct).toBe(true)
    const dx = left + 5 - start.x
    const dy = 7 - start.y
    const length = Math.hypot(dx, dy)
    expect(route.lengthM).toBeCloseTo(length, 10)
    expect(sample.direction.x).toBeCloseTo(dx / length, 10)
    expect(sample.direction.y).toBeCloseTo(dy / length, 10)
    expect(output[0]).toBeCloseTo(sample.direction.x, 5)
    expect(output[1]).toBeCloseTo(sample.direction.y, 5)
  })

  it('консервативно отклоняет возврат из двусторонней горловины разной глубины', () => {
    const small = 0.15
    const common = 0.2
    const low = 1.325
    const high = 1.675
    for (const depth of [0.03, 0.07, 0.12]) {
      const left = 1.43
      const right = left + depth
      const map = makeMap({
        width: 3,
        height: 3,
        obstacles: [
          closedObstacle('bottom', [
            { x: left, y: 0 },
            { x: right, y: 0 },
            { x: right, y: low },
            { x: left, y: low },
          ]),
          closedObstacle('top', [
            { x: left, y: high },
            { x: right, y: high },
            { x: right, y: 3 },
            { x: left, y: 3 },
          ]),
        ],
        points: [makePoint('door', 2.4, 1.5)],
      })
      expect(validateMapGeometry(map).valid).toBe(true)
      const system = prepareNavigation({
        map,
        activeParticipants: [
          { radiusM: small },
          { radiusM: common },
        ],
        goalPointIds: ['door'],
      })
      const before = { x: 1.33, y: 1.5 }
      expect(system.getRoute('door', before, small).status).toBe(
        'unreachable',
      )
      const handle = system.getGoalHandle('door')
      const output = new Float64Array(2)
      for (const x of [
        left + 0.001,
        (left + right) / 2,
        right - 0.001,
      ]) {
        for (const yOffset of [-0.015, 0, 0.015]) {
          const start = { x, y: 1.5 + yOffset }
          if (!checkPosition(map, start, small).allowed) continue
          if (checkPosition(map, start, common).allowed) continue
          const sample = system.sampleDirection('door', start, small)
          const route = system.getRoute('door', start, small)
          expect(sample.status, JSON.stringify({ depth, start })).toBe(
            'unreachable',
          )
          expect(route.status, JSON.stringify({ depth, start })).toBe(
            'unreachable',
          )
          expect(
            handle.sampleDirectionInto(
              start.x,
              start.y,
              small,
              output,
            ),
          ).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
        }
      }
    }
  })

  it('не назначает ready, если общий диск не может накрыть дверь у границы', () => {
    const radius = 0.35
    const map = makeMap({
      points: [makePoint('door', 0.05, 0.05)],
    })
    expect(validateMapGeometry(map).valid).toBe(true)
    expect(
      Math.hypot(radius - 0.05, radius - 0.05),
    ).toBeGreaterThan(radius)
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: radius }],
      goalPointIds: ['door'],
    })
    const field = system.getField('door')!
    expect(field.status).toBe('unreachable')
    expect(field.unreachableReason).toBe('no_approach_point')
    expect(field.approachPoint).toBeNull()
    expect(field.directions).toBeNull()
    expect(system.unreachableGoalCount).toBe(1)
    expect(system.unreachableGoalIds).toEqual(['door'])
    expect(system.unreachableQueryCount).toBe(0)

    const start = { x: 0.7, y: 0.5 }
    const route = system.getRoute('door', start, radius)
    expect(route.status).toBe('unreachable')
    expect(route.reason).toBe('no_approach_point')
    expect(system.unreachableGoalCount).toBe(1)
    expect(system.unreachableQueryCount).toBe(1)
    const sample = system.sampleDirection('door', start, radius)
    expect(sample.status).toBe('unreachable')
    expect(sample.reason).toBe('no_approach_point')
    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(start.x, start.y, radius, output),
    ).toBe(NAVIGATION_SAMPLE_UNREACHABLE)
    expect(output[0]).toBe(0)
    expect(output[1]).toBe(0)
  })

  it('у границы использует минимальный допуск и проверяет диск фактического радиуса', () => {
    const common = 0.35
    const small = 0.2
    const doorX = 0.1500005
    const map = makeMap({
      points: [makePoint('door', doorX, 3)],
    })
    const start = { x: 0.7, y: 3 }
    const witness = { x: 0.35000001, y: 3 }
    expect(checkPosition(map, witness, common).allowed).toBe(true)
    expect(
      Math.hypot(witness.x - doorX, witness.y - 3),
    ).toBeLessThanOrEqual(small)
    const system = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: small }, { radiusM: common }],
      goalPointIds: ['door'],
    })
    const field = system.getField('door')!
    expect(field.status).toBe('ready')
    expect(field.approachPoint).not.toBeNull()
    const approach = field.approachPoint!
    expect(checkPosition(map, approach, common).allowed).toBe(true)
    expect(field.approachDistanceM).toBeLessThanOrEqual(small)
    expect(field.approachDistanceM).toBeGreaterThan(common - doorX - 1e-9)
    expect(field.approachDistanceM).toBeLessThan(common - doorX + 1e-8)
    const route = system.getRoute('door', start, small)
    expect(route.status).toBe('ok')
    expect(
      checkPath(
        map,
        route.points[0]!,
        route.points[1]!,
        common,
      ).allowed,
    ).toBe(true)
    expect(system.sampleDirection('door', start, small).status).toBe('ok')
    const handle = system.getGoalHandle('door')
    const output = new Float64Array(2)
    expect(
      handle.sampleDirectionInto(start.x, start.y, small, output),
    ).toBe(NAVIGATION_SAMPLE_OK)
    const witnessSample = system.sampleDirection('door', witness, small)
    expect(witnessSample.status).toBe('ok')
    expect(witnessSample.atGoal).toBe(true)

    // Чуть более далёкая дверь: общий центр ещё допустим, но фактический
    // радиус 0,20 уже не достаёт — нужна диагностика, а не ready-обман.
    const farDoorX = 0.149999
    const farMap = makeMap({
      points: [makePoint('door', farDoorX, 3)],
    })
    const farSystem = prepareNavigation({
      map: farMap,
      activeParticipants: [{ radiusM: small }, { radiusM: common }],
      goalPointIds: ['door'],
    })
    const farField = farSystem.getField('door')!
    expect(farField.status).toBe('ready')
    expect(farField.approachDistanceM).toBeGreaterThan(small)
    const farSample = farSystem.sampleDirection('door', start, small)
    expect(farSample.status).toBe('unreachable')
    expect(farSample.reason).toBe('agent_too_small_for_common_approach')
    const farRoute = farSystem.getRoute('door', start, small)
    expect(farRoute.status).toBe('unreachable')
    expect(farRoute.reason).toBe('agent_too_small_for_common_approach')
    expect(farSystem.unreachableGoalCount).toBe(0)
    expect(
      farSystem.getGoalHandle('door').sampleDirectionInto(
        start.x,
        start.y,
        small,
        output,
      ),
    ).toBe(NAVIGATION_SAMPLE_AGENT_TOO_SMALL)
  })
})
