import { describe, expect, it } from 'vitest'
import type { MapEntity, MapPoint } from '@/models/map'
import { checkPath, checkPosition, validateMapGeometry } from '@/engine/geometry'
import { ExitPlacementWorkspace, RoomService } from './index'

function makePoint(
  id: string,
  x: number,
  y: number,
  capacity = 500,
  throughput = 2,
): MapPoint {
  return {
    id,
    name: id,
    position: { x, y },
    room: { capacity, throughput },
  }
}

function makeMap(
  points: readonly MapPoint[],
  width = 12,
  height = 8,
  obstacles: MapEntity['obstacles'] = [],
): MapEntity {
  return {
    id: 'exit-map',
    name: 'Exit map',
    bounds: { x: 0, y: 0, width, height },
    obstacles: [...obstacles],
    points: [...points],
  }
}

function makeWall(
  id: string,
  start: { x: number; y: number },
  end: { x: number; y: number },
): MapEntity['obstacles'][number] {
  return {
    id,
    name: id,
    closed: false,
    vertices: [start, end],
  }
}

function snapshot(
  agents: readonly { x: number; y: number; radius: number }[],
  active?: readonly number[],
): { x: number[]; y: number[]; radiusM: number[]; active?: Uint8Array } {
  return {
    x: agents.map((agent) => agent.x),
    y: agents.map((agent) => agent.y),
    radiusM: agents.map((agent) => agent.radius),
    ...(active ? { active: Uint8Array.from(active) } : {}),
  }
}

describe('ExitPlacementWorkspace: непрерывная проходимость выхода', () => {
  it('не выводит диск 0,60 через проём 0,20 на другую сторону стены', () => {
    const door = makePoint('a', 0.4, 0.41, 1)
    const map = makeMap([door], 4, 0.82, [
      makeWall('lower', { x: 0.85, y: 0 }, { x: 0.85, y: 0.31 }),
      makeWall('upper', { x: 0.85, y: 0.51 }, { x: 0.85, y: 0.82 }),
    ])
    expect(validateMapGeometry(map).valid).toBe(true)

    const service = new RoomService({ map })
    const positions = [door.position, door.position]
    expect(
      service.requestEntry({
        agentIndex: 0,
        pointId: 'a',
        timeMs: 0,
        x: positions[0]!.x,
        y: positions[0]!.y,
        radiusM: 0.3,
      }),
    ).toBe('queued')
    service.advance(0, snapshot([
      { ...positions[0]!, radius: 0.3 },
      { ...positions[1]!, radius: 0.3 },
    ]))
    expect(service.getInsidePointId(0)).toBe('a')

    expect(
      service.requestEntry({
        agentIndex: 1,
        pointId: 'a',
        timeMs: 500,
        x: positions[1]!.x,
        y: positions[1]!.y,
        radiusM: 0.3,
      }),
    ).toBe('queued')
    expect(service.requestExit(0, 500)).toBe('queued')
    const result = service.advance(500, snapshot([
      { ...positions[0]!, radius: 0.3 },
      { ...positions[1]!, radius: 0.3 },
    ]))
    expect(result.events).toEqual([])
    expect(service.getInsidePointId(0)).toBe('a')
    expect(service.getQueuedExitAgentIds('a')).toEqual([0])

    // Проверяем, что валидная сама по себе точка за стеной недостижима диском.
    const across = { x: 1.15, y: 0.41 }
    expect(checkPosition(map, across, 0.3).allowed).toBe(true)
    expect(checkPath(map, door.position, across, 0.3)).toMatchObject({
      allowed: false,
      reason: 'WALL',
    })
  })

  it('ищет допустимый центр у двери рядом со стеной и проверяет путь к нему', () => {
    const wall = makeWall('wall', { x: 5, y: 0 }, { x: 5, y: 10 })
    const door = makePoint('a', 4.9, 5, 1)
    const map = makeMap([door], 10, 10, [wall])
    expect(checkPosition(map, door.position, 0.25).allowed).toBe(false)

    const workspace = new ExitPlacementWorkspace(
      map,
      snapshot([{ x: door.position.x, y: door.position.y, radius: 0.25 }]),
      [1],
    )
    const placement = workspace.findSafePosition(0, door.position, 0.25)
    expect(placement).not.toBeNull()
    if (!placement) return
    expect(checkPosition(map, placement, 0.25).allowed).toBe(true)

    // Дверь должна попадать в круг допустимого положения у двери, из
    // которого диск непрерывно проходит до найденной позиции.
    let hasReachableDoorStart = false
    for (let sample = 0; sample < 360; sample += 1) {
      const angle = (sample * Math.PI) / 180
      const start = {
        x: door.position.x + Math.cos(angle) * 0.25,
        y: door.position.y + Math.sin(angle) * 0.25,
      }
      if (!checkPosition(map, start, 0.25).allowed) continue
      if (checkPath(map, start, placement, 0.25).allowed) {
        hasReachableDoorStart = true
        break
      }
    }
    expect(hasReachableDoorStart).toBe(true)
    expect(placement.x).toBeLessThan(4.75)
  })
})

describe('ExitPlacementWorkspace: поиск без привязки к фиксированной сетке углов', () => {
  const runRotatedCorridor = (angle: number, options?: { directionsPerRing?: number }) => {
    const door = makePoint('a', 4, 4, 1)
    const radius = 0.25
    const axis = { x: Math.cos(angle), y: Math.sin(angle) }
    const local = (s: number, t = 0) => ({
      x: 4 + s * axis.x - t * axis.y,
      y: 4 + s * axis.y + t * axis.x,
    })
    const map = makeMap([door], 8, 8, [
      makeWall('side-1', local(-3.5, 0.28), local(3.5, 0.28)),
      makeWall('side-2', local(-3.5, -0.28), local(3.5, -0.28)),
      makeWall('back', local(-3.5, -0.28), local(-3.5, 0.28)),
      makeWall('front', local(3.5, -0.28), local(3.5, 0.28)),
    ])
    expect(validateMapGeometry(map).valid).toBe(true)
    expect(checkPath(map, door.position, local(1), radius).allowed).toBe(true)

    const positions = [door.position, door.position]
    const service = new RoomService({ map, options: options ? { exitPlacement: options } : {} })
    const snapshotValue = snapshot([
      { ...positions[0]!, radius },
      { ...positions[1]!, radius },
    ])
    expect(
      service.requestEntry({
        agentIndex: 0,
        pointId: 'a',
        timeMs: 0,
        x: positions[0]!.x,
        y: positions[0]!.y,
        radiusM: radius,
      }),
    ).toBe('queued')
    service.advance(0, snapshotValue)
    expect(
      service.requestEntry({
        agentIndex: 1,
        pointId: 'a',
        timeMs: 500,
        x: positions[1]!.x,
        y: positions[1]!.y,
        radiusM: radius,
      }),
    ).toBe('queued')
    expect(service.requestExit(0, 500)).toBe('queued')
    const events = [500, 3000, 10000].flatMap((timeMs) =>
      service.advance(timeMs, snapshotValue).events,
    )
    return {
      map,
      door: door.position,
      radius,
      events,
      occupancy: service.getOccupancy('a'),
      queuedExit: service.getQueuedExitAgentIds('a'),
      queuedEntry: service.getQueuedEntryAgentIds('a'),
    }
  }

  it('находит выход в коридоре 0,56 м при повороте 11,25° без взаимоблокировки', () => {
    const result = runRotatedCorridor(Math.PI / 16)
    expect(result.events.map((event) => event.kind)).toEqual(['exit', 'entry'])
    const exit = result.events[0]!
    expect(exit.kind).toBe('exit')
    if (exit.kind !== 'exit') return
    expect(checkPosition(result.map, { x: exit.x, y: exit.y }, result.radius).allowed).toBe(true)
    expect(checkPath(result.map, result.door, { x: exit.x, y: exit.y }, result.radius).allowed).toBe(true)
    expect(Math.hypot(exit.x - result.door.x, exit.y - result.door.y)).toBeGreaterThanOrEqual(0.5)
    expect(Math.hypot(exit.x - result.door.x, exit.y - result.door.y)).toBeLessThanOrEqual(5)
    expect(result.occupancy).toBe(1)
    expect(result.queuedExit).toEqual([])
    expect(result.queuedEntry).toEqual([])
  })

  it('сохраняет найденную позицию при произвольном угле и малом числе направлений', () => {
    const first = runRotatedCorridor((37 * Math.PI) / 180, { directionsPerRing: 4 })
    const second = runRotatedCorridor((37 * Math.PI) / 180, { directionsPerRing: 4 })
    expect(first.events.map((event) => event.kind)).toEqual(['exit', 'entry'])
    expect(second.events).toEqual(first.events)
  })
})

describe('ExitPlacementWorkspace: уточнение промежутков между кольцами', () => {
  const runRadialAisle = (spec: {
    offsetX: number
    offsetY: number
    doorX: number
    waitingX: number
    waitingY?: number
  }) => {
    const radius = 0.25
    const width = 1.25
    const height = 0.51
    const centerY = spec.offsetY + height / 2
    const door = makePoint('a', spec.offsetX + spec.doorX, centerY, 1)
    const waiting = {
      x: spec.offsetX + spec.waitingX,
      y: spec.waitingY ?? centerY,
    }
    const map = makeMap([door], width, height)
    map.bounds.x = spec.offsetX
    map.bounds.y = spec.offsetY
    expect(validateMapGeometry(map).valid).toBe(true)
    expect(checkPosition(map, waiting, radius).allowed).toBe(true)

    const positions = [door.position, waiting]
    const snapshotAtEntry = snapshot(
      positions.map((point) => ({ ...point, radius })),
      [1, 0],
    )
    const snapshotAtExit = snapshot(
      positions.map((point) => ({ ...point, radius })),
      [0, 1],
    )
    const service = new RoomService({ map })
    expect(
      service.requestEntry({
        agentIndex: 0,
        pointId: 'a',
        timeMs: 0,
        x: door.position.x,
        y: door.position.y,
        radiusM: radius,
      }),
    ).toBe('queued')
    expect(service.advance(0, snapshotAtEntry).events.map((event) => event.kind)).toEqual(['entry'])
    expect(
      service.requestEntry({
        agentIndex: 1,
        pointId: 'a',
        timeMs: 500,
        x: waiting.x,
        y: waiting.y,
        radiusM: radius,
      }),
    ).toBe('queued')
    expect(service.requestExit(0, 500)).toBe('queued')
    const events = [500, 3000, 10000].flatMap((timeMs) =>
      service.advance(timeMs, snapshotAtExit).events,
    )
    return { map, door, waiting, radius, events, service }
  }

  const expectSafeExit = (run: ReturnType<typeof runRadialAisle>): void => {
    expect(run.events.map((event) => event.kind)).toEqual(['exit', 'entry'])
    const exit = run.events[0]!
    expect(exit.kind).toBe('exit')
    if (exit.kind !== 'exit') return
    const door = run.door.position
    const placement = { x: exit.x, y: exit.y }
    expect(checkPosition(run.map, placement, run.radius).allowed).toBe(true)
    expect(checkPath(run.map, door, placement, run.radius).allowed).toBe(true)
    expect(Math.hypot(placement.x - run.waiting.x, placement.y - run.waiting.y)).toBeGreaterThanOrEqual(
      2 * run.radius - 1e-12,
    )
    const radialDistance = Math.hypot(placement.x - door.x, placement.y - door.y)
    // Свободная позиция лежит между базовыми кольцами 0,50 и 0,75 м.
    expect(radialDistance).toBeGreaterThan(0.5)
    expect(radialDistance).toBeLessThan(0.75)
    expect(run.service.getOccupancy('a')).toBe(1)
    expect(run.service.getQueuedExitAgentIds('a')).toEqual([])
    expect(run.service.getQueuedEntryAgentIds('a')).toEqual([])
  }

  it('находит свободный выход на 0,65 м между базовыми кольцами 0,50 и 0,75 м', () => {
    expectSafeExit(runRadialAisle({
      offsetX: 0,
      offsetY: 0,
      doorX: 0.3,
      waitingX: 0.4,
    }))
  })

  it('сохраняет уточнение для сдвинутой карты и другой свободной радиальной зоны', () => {
    const translated = runRadialAisle({
      offsetX: 2.25,
      offsetY: 4.4,
      doorX: 0.3,
      waitingX: 0.4,
    })
    expectSafeExit(translated)
    const narrowed = runRadialAisle({
      offsetX: 1.5,
      offsetY: 0.75,
      doorX: 0.26,
      waitingX: 0.4,
    })
    expectSafeExit(narrowed)
    const shiftedLateral = runRadialAisle({
      offsetX: 0.4,
      offsetY: 2.1,
      doorX: 0.3,
      waitingX: 0.4,
      waitingY: 2.1 + 0.51 / 2 - 0.004,
    })
    expectSafeExit(shiftedLateral)
  })
})

describe('ExitPlacementWorkspace: устойчивость к разбиению прямой стены', () => {
  const runSegmentedAisle = (spec: {
    vertexCount?: number
    separateObstacleCount?: number
    offsetX?: number
    offsetY?: number
  }) => {
    const radius = 0.25
    const width = 1.25
    const height = 0.51
    const offsetX = spec.offsetX ?? 0
    const offsetY = spec.offsetY ?? 0
    const centerY = offsetY + height / 2
    const door = makePoint('a', offsetX + 0.3, centerY, 1)
    const waiting = { x: offsetX + 0.4, y: centerY }
    const slot = { x: offsetX + 0.95, y: centerY }
    const startX = offsetX + 0.3
    const endX = offsetX + 0.65
    let obstacles: MapEntity['obstacles']
    if (spec.separateObstacleCount !== undefined) {
      const count = spec.separateObstacleCount
      const vertices = Array.from({ length: count + 1 }, (_, index) => ({
        x: startX + ((endX - startX) * index) / count,
        y: offsetY,
      }))
      obstacles = vertices.slice(0, count).map((start, index) =>
        makeWall(`wall-${index}`, start, vertices[index + 1]!),
      )
    } else {
      const count = spec.vertexCount ?? 2
      const vertices = Array.from({ length: count }, (_, index) => ({
        x: startX + ((endX - startX) * index) / (count - 1),
        y: offsetY,
      }))
      obstacles = [{
        id: 'wall',
        name: 'wall',
        closed: false,
        vertices,
      }]
    }
    const map = makeMap([door], width, height, obstacles)
    map.bounds.x = offsetX
    map.bounds.y = offsetY
    const originalGeometry = JSON.stringify(map.obstacles.map((obstacle) => obstacle.vertices))
    expect(validateMapGeometry(map).valid).toBe(true)
    expect(checkPosition(map, waiting, radius).allowed).toBe(true)
    expect(checkPosition(map, slot, radius).allowed).toBe(true)
    expect(checkPath(map, door.position, slot, radius).allowed).toBe(true)

    const positions = [door.position, waiting]
    const snapshotAtEntry = snapshot(
      positions.map((point) => ({ ...point, radius })),
      [1, 0],
    )
    const snapshotAtExit = snapshot(
      positions.map((point) => ({ ...point, radius })),
      [0, 1],
    )
    const service = new RoomService({ map })
    expect(
      service.requestEntry({
        agentIndex: 0,
        pointId: 'a',
        timeMs: 0,
        x: door.position.x,
        y: door.position.y,
        radiusM: radius,
      }),
    ).toBe('queued')
    expect(service.advance(0, snapshotAtEntry).events.map((event) => event.kind)).toEqual(['entry'])
    expect(
      service.requestEntry({
        agentIndex: 1,
        pointId: 'a',
        timeMs: 500,
        x: waiting.x,
        y: waiting.y,
        radiusM: radius,
      }),
    ).toBe('queued')
    expect(service.requestExit(0, 500)).toBe('queued')
    const events = [500, 3000, 10000].flatMap((timeMs) =>
      service.advance(timeMs, snapshotAtExit).events,
    )
    expect(JSON.stringify(map.obstacles.map((obstacle) => obstacle.vertices))).toBe(originalGeometry)
    return { map, door, waiting, radius, events, service }
  }

  const expectSegmentedExit = (run: ReturnType<typeof runSegmentedAisle>): void => {
    expect(run.events.map((event) => event.kind)).toEqual(['exit', 'entry'])
    const exit = run.events[0]!
    expect(exit.kind).toBe('exit')
    if (exit.kind !== 'exit') return
    const placement = { x: exit.x, y: exit.y }
    expect(checkPosition(run.map, placement, run.radius).allowed).toBe(true)
    expect(checkPath(run.map, run.door.position, placement, run.radius).allowed).toBe(true)
    expect(Math.hypot(placement.x - run.waiting.x, placement.y - run.waiting.y)).toBeGreaterThanOrEqual(
      2 * run.radius - 1e-12,
    )
    expect(run.service.getQueuedExitAgentIds('a')).toEqual([])
    expect(run.service.getQueuedEntryAgentIds('a')).toEqual([])
  }

  it.each([2, 3, 17, 145])(
    'даёт одинаковый выход при разбиении стены на %i вершин',
    (vertexCount) => {
      const simple = runSegmentedAisle({ vertexCount: 2 })
      const segmented = runSegmentedAisle({ vertexCount })
      expectSegmentedExit(segmented)
      expect(segmented.events).toEqual(simple.events)
    },
  )

  it('схлопывает коллинеарную цепочку из отдельных препятствий и сохраняет сдвиг', () => {
    const separate = runSegmentedAisle({ separateObstacleCount: 144 })
    expectSegmentedExit(separate)
    const shifted = runSegmentedAisle({
      vertexCount: 145,
      offsetX: 2.25,
      offsetY: 4.4,
    })
    expectSegmentedExit(shifted)
    const summary = (events: typeof shifted.events) => events.map((event) => [
      event.kind,
      event.pointId,
      event.agentIndex,
      event.timeMs,
    ])
    expect(summary(shifted.events)).toEqual(summary(separate.events))
  })
})
