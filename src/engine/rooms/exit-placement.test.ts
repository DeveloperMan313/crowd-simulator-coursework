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
): { x: number[]; y: number[]; radiusM: number[] } {
  return {
    x: agents.map((agent) => agent.x),
    y: agents.map((agent) => agent.y),
    radiusM: agents.map((agent) => agent.radius),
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
