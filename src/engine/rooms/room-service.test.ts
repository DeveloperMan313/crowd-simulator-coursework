import { describe, expect, it } from 'vitest'
import type { MapEntity, MapPoint } from '@/models/map'
import { checkPosition } from '@/engine/geometry'
import {
  RoomService,
  type RoomAdvanceResult,
  type RoomDefinition,
  type RoomWorldSnapshot,
} from './index'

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
  bounds = { x: 0, y: 0, width: 10, height: 10 },
  obstacles: MapEntity['obstacles'] = [],
): MapEntity {
  return {
    id: 'rooms-map',
    name: 'Rooms map',
    bounds,
    obstacles: [...obstacles],
    points: [...points],
  }
}

interface AgentSnapshotSpec {
  readonly x: number
  readonly y: number
  readonly radius?: number
}

function snapshot(
  agents: readonly AgentSnapshotSpec[],
  active?: readonly number[],
): RoomWorldSnapshot {
  const count = agents.length
  const x = new Float64Array(count)
  const y = new Float64Array(count)
  const radiusM = new Float64Array(count)
  agents.forEach((agent, index) => {
    x[index] = agent.x
    y[index] = agent.y
    radiusM[index] = agent.radius ?? 0.25
  })
  return {
    x,
    y,
    radiusM,
    ...(active ? { active: Uint8Array.from(active) } : {}),
  }
}

describe('RoomService: приём, вместимость и фактический радиус', () => {
  it('принимает по фактическому радиусу, уважает вместимость и хранит FIFO', () => {
    const map = makeMap([makePoint('room', 5, 5, 1, 1000)])
    const service = new RoomService({ map })
    expect(service.getFreeCapacity('room')).toBe(1)

    expect(
      service.requestEntry({
        agentIndex: 0,
        pointId: 'room',
        timeMs: 0,
        x: 5.25,
        y: 5,
        radiusM: 0.25,
      }),
    ).toBe('queued')
    expect(
      service.requestEntry({
        agentIndex: 0,
        pointId: 'room',
        timeMs: 0,
        x: 5.25,
        y: 5,
        radiusM: 0.25,
      }),
    ).toBe('already-pending')
    expect(
      service.requestEntry({
        agentIndex: 1,
        pointId: 'room',
        timeMs: 0,
        x: 5.5,
        y: 5,
        radiusM: 0.25,
      }),
    ).toBe('out-of-range')
    expect(
      service.requestEntry({
        agentIndex: 2,
        pointId: 'room',
        timeMs: 0,
        x: 5.1,
        y: 5,
        radiusM: 0.2,
      }),
    ).toBe('queued')

    const snap = snapshot([
      { x: 5.25, y: 5 },
      { x: 5.5, y: 5 },
      { x: 5.1, y: 5, radius: 0.2 },
    ])
    const first = service.advance(0, snap)
    expect(first.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['entry', 0, 0],
    ])
    expect(service.getOccupancy('room')).toBe(1)
    expect(service.getFreeCapacity('room')).toBe(0)
    expect(service.getInsidePointId(0)).toBe('room')
    expect(service.getQueuedEntryAgentIds('room')).toEqual([2])
    expect(
      service.requestEntry({
        agentIndex: 0,
        pointId: 'room',
        timeMs: 1,
        x: 5.25,
        y: 5,
        radiusM: 0.25,
      }),
    ).toBe('inside')

    // Вместимость заполнена: второй агент ждёт снаружи и не вытесняет первого.
    const blocked = service.advance(500, snap)
    expect(blocked.events).toEqual([])
    expect(service.getOccupancy('room')).toBe(1)
    expect(service.getQueuedEntryAgentIds('room')).toEqual([2])
    expect(service.getFreeCapacity('room')).toBe(0)
  })
})

describe('RoomService: общая пропускная способность и приоритет выхода', () => {
  it('делит один лимит чел/с между входом и выходом с приоритетом выхода', () => {
    const map = makeMap([makePoint('room', 5, 5, 10, 2)])
    const service = new RoomService({ map })
    const snap = snapshot(
      Array.from({ length: 6 }, () => ({ x: 5, y: 5 })),
    )

    // Заполняем четверых с интервалом 1 / 2 чел/с = 500 мс.
    for (const agentIndex of [0, 1, 2, 3]) {
      service.requestEntry({
        agentIndex,
        pointId: 'room',
        timeMs: 0,
        x: 5,
        y: 5,
        radiusM: 0.25,
      })
    }
    const fillTimes = [0, 500, 1000, 1500].map((timeMs) => {
      const result = service.advance(timeMs, snap)
      return result.events.map((event) => [event.kind, event.agentIndex, event.timeMs])
    })
    expect(fillTimes).toEqual([
      [['entry', 0, 0]],
      [['entry', 1, 500]],
      [['entry', 2, 1000]],
      [['entry', 3, 1500]],
    ])
    expect(service.getOccupancy('room')).toBe(4)

    // Обе очереди одновременно: выходы пошли первыми, затем входы, шаг 500 мс.
    service.requestExit(1, 3000)
    service.requestExit(0, 3000)
    service.requestEntry({
      agentIndex: 4,
      pointId: 'room',
      timeMs: 3000,
      x: 5,
      y: 5,
      radiusM: 0.25,
    })
    service.requestEntry({
      agentIndex: 5,
      pointId: 'room',
      timeMs: 3000,
      x: 5,
      y: 5,
      radiusM: 0.25,
    })
    expect(service.getQueuedExitAgentIds('room')).toEqual([1, 0])
    expect(service.getQueuedEntryAgentIds('room')).toEqual([4, 5])

    const events = [3000, 3500, 4000, 4500].flatMap((timeMs) =>
      service
        .advance(timeMs, snap)
        .events.map((event) => [event.kind, event.agentIndex, event.timeMs]),
    )
    expect(events).toEqual([
      ['exit', 1, 3000],
      ['exit', 0, 3500],
      ['entry', 4, 4000],
      ['entry', 5, 4500],
    ])
    expect(service.getOccupancy('room')).toBe(4)
    expect(service.getInsidePointId(1)).toBeNull()
    expect(service.getInsidePointId(4)).toBe('room')
  })

  it('снимает устаревшую заявку без расхода слота и не блокирует следующего', () => {
    const map = makeMap([makePoint('room', 5, 5, 2, 2)])
    const service = new RoomService({ map })
    const atDoor = { x: 5, y: 4.75 }
    const displaced = { x: 5, y: 5.8 }
    const touching = { x: 5, y: 5.25 }

    service.requestEntry({
      agentIndex: 0,
      pointId: 'room',
      timeMs: 0,
      x: atDoor.x,
      y: atDoor.y,
      radiusM: 0.25,
    })
    const initial = service.advance(0, snapshot([atDoor, atDoor, atDoor]))
    expect(initial.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['entry', 0, 0],
    ])
    expect(service.getOccupancy('room')).toBe(1)

    for (const agentIndex of [1, 2]) {
      service.requestEntry({
        agentIndex,
        pointId: 'room',
        timeMs: 0,
        x: atDoor.x,
        y: atDoor.y,
        radiusM: 0.25,
      })
    }
    expect(service.getQueuedEntryAgentIds('room')).toEqual([1, 2])

    // К моменту обслуживания первого ожидающего оттеснили от двери,
    // а второй всё ещё касается двери: слот достаётся второму в 500 мс.
    const served = service.advance(
      500,
      snapshot([atDoor, displaced, touching]),
    )
    expect(served.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['entry', 2, 500],
    ])
    expect(service.getOccupancy('room')).toBe(2)
    expect(service.getQueuedEntryAgentIds('room')).toEqual([])
    expect(service.getInsidePointId(1)).toBeNull()

    // Вытесненный агент остаётся снаружи и после освобождения места может снова войти.
    service.requestExit(0, 1000)
    service.requestEntry({
      agentIndex: 1,
      pointId: 'room',
      timeMs: 1000,
      x: touching.x,
      y: touching.y,
      radiusM: 0.25,
    })
    const exitResult = service.advance(
      1000,
      snapshot([atDoor, touching, touching]),
    )
    expect(exitResult.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['exit', 0, 1000],
    ])
    const reentered = service.advance(
      1500,
      snapshot([atDoor, touching, touching]),
    )
    expect(
      reentered.events.map((event) => [event.kind, event.agentIndex, event.timeMs]),
    ).toEqual([['entry', 1, 1500]])
    expect(service.getOccupancy('room')).toBe(2)
    expect(service.getInsidePointId(1)).toBe('room')
  })

  it('не блокирует выход ожидающими входа при заполнении и продвигает очередь после освобождения места', () => {
    const map = makeMap([makePoint('room', 5, 5, 2, 2)])
    const service = new RoomService({ map })
    const agentsAtDoor = Array.from({ length: 4 }, () => ({ x: 5, y: 5 }))
    const snap = snapshot(agentsAtDoor)

    // Двое внутри.
    for (const agentIndex of [0, 1]) {
      service.requestEntry({
        agentIndex,
        pointId: 'room',
        timeMs: 0,
        x: 5,
        y: 5,
        radiusM: 0.25,
      })
    }
    service.advance(0, snap)
    service.advance(500, snap)
    expect(service.getOccupancy('room')).toBe(2)

    // Двое ждут снаружи у двери; заполнение не даёт им войти.
    for (const agentIndex of [2, 3]) {
      service.requestEntry({
        agentIndex,
        pointId: 'room',
        timeMs: 2000,
        x: 5,
        y: 5,
        radiusM: 0.25,
      })
    }
    expect(service.advance(2000, snap).events).toEqual([])
    expect(service.getOccupancy('room')).toBe(2)
    expect(service.getQueuedEntryAgentIds('room')).toEqual([2, 3])
    expect(service.estimateWaitSeconds('room', 2100)).toBeGreaterThan(0)

    // Выход запрашивается позже: ожидающие входа у двери не мешают выходу,
    // а безопасная позиция находится в обход занятой двери.
    expect(service.requestExit(0, 3000)).toBe('queued')
    const freed = service.advance(3000, snap)
    expect(freed.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['exit', 0, 3000],
    ])
    const freedEntry = service.advance(3500, snap)
    expect(
      freedEntry.events.map((event) => [event.kind, event.agentIndex, event.timeMs]),
    ).toEqual([['entry', 2, 3500]])
    expect(service.getOccupancy('room')).toBe(2)
    expect(service.getQueuedEntryAgentIds('room')).toEqual([3])
    const exitEvent = freed.events[0]!
    expect(exitEvent.kind).toBe('exit')
    if (exitEvent.kind === 'exit') {
      const distance = Math.hypot(exitEvent.x - 5, exitEvent.y - 5)
      expect(distance).toBeGreaterThanOrEqual(0.5)
      expect(checkPosition(map, { x: exitEvent.x, y: exitEvent.y }, 0.25).allowed).toBe(true)
    }

    service.requestExit(1, 5000)
    const exited = service.advance(5000, snap)
    expect(exited.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['exit', 1, 5000],
    ])
    const entered = service.advance(5500, snap)
    expect(entered.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['entry', 3, 5500],
    ])
    expect(service.getOccupancy('room')).toBe(2)
  })
})

describe('RoomService: безопасный выход', () => {
  it('обходит стену и активного соседа, проверяя геометрию и радиусы', () => {
    const wall: MapEntity['obstacles'][number] = {
      id: 'wall',
      name: 'wall',
      closed: false,
      vertices: [
        { x: 5, y: 0 },
        { x: 5, y: 10 },
      ],
    }
    const map = makeMap([makePoint('room', 4.9, 5, 1, 1000)], undefined, [wall])
    const service = new RoomService({ map })
    expect(
      service.requestEntry({
        agentIndex: 0,
        pointId: 'room',
        timeMs: 0,
        x: 4.9,
        y: 5,
        radiusM: 0.25,
      }),
    ).toBe('queued')
    service.advance(0, snapshot([{ x: 4.9, y: 5 }]))
    expect(service.getInsidePointId(0)).toBe('room')

    // Сосед перекрывает ближайшую свободную точку слева от стены.
    const snap = snapshot([
      { x: 4.9, y: 5, radius: 0.25 },
      { x: 4.65, y: 5, radius: 0.25 },
    ])
    service.requestExit(0, 1000)
    const result = service.advance(1000, snap)
    const exitEvent = result.events.find((event) => event.kind === 'exit')
    expect(exitEvent).toBeDefined()
    expect(exitEvent?.kind).toBe('exit')
    if (exitEvent?.kind === 'exit') {
      expect(exitEvent.x).toBeLessThan(4.75)
      expect(checkPosition(map, { x: exitEvent.x, y: exitEvent.y }, 0.25).allowed).toBe(true)
      const neighborDistance = Math.hypot(exitEvent.x - 4.65, exitEvent.y - 5)
      expect(neighborDistance).toBeGreaterThanOrEqual(0.5)
    }
  })

  it('остаётся в помещении при отсутствии места снаружи и выходит после освобождения', () => {
    const map = makeMap(
      [makePoint('tight', 0.5, 0.5, 1, 1000)],
      { x: 0, y: 0, width: 1, height: 1 },
    )
    const service = new RoomService({ map })
    service.requestEntry({
      agentIndex: 0,
      pointId: 'tight',
      timeMs: 0,
      x: 0.5,
      y: 0.5,
      radiusM: 0.25,
    })
    service.advance(0, snapshot([{ x: 0.5, y: 0.5 }]))
    expect(service.getInsidePointId(0)).toBe('tight')

    // Сосед в центре не даёт разместить агента радиуса 0.25 в допустимом квадрате.
    const blockedSnap = snapshot([
      { x: 0.5, y: 0.5, radius: 0.25 },
      { x: 0.5, y: 0.5, radius: 0.25 },
    ])
    service.requestExit(0, 1000)
    const blocked = service.advance(1000, blockedSnap)
    expect(blocked.events).toEqual([])
    expect(service.getInsidePointId(0)).toBe('tight')
    expect(service.getQueuedExitAgentIds('tight')).toEqual([0])

    // Сосед ушёл: место освободилось, запрос выхода выполняется без взаимоблокировки.
    const freeSnap = snapshot([
      { x: 0.5, y: 0.5, radius: 0.25 },
      { x: 2, y: 2, radius: 0.25 },
    ])
    const released = service.advance(2000, freeSnap)
    expect(released.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['exit', 0, 2000],
    ])
    expect(service.getOccupancy('tight')).toBe(0)
  })
})

describe('RoomService: детерминизм и настройки конкретной точки', () => {
  it('применяет вместимость и пропускную способность каждой точки отдельно', () => {
    const map = makeMap([
      makePoint('slow', 2, 5, 5, 1),
      makePoint('fast', 8, 5, 5, 4),
    ])
    const service = new RoomService({ map })
    const snap = snapshot(
      Array.from({ length: 4 }, (_, index) => ({
        x: index < 2 ? 2 : 8,
        y: 5,
      })),
    )
    for (const agentIndex of [0, 1]) {
      service.requestEntry({
        agentIndex,
        pointId: 'slow',
        timeMs: 0,
        x: 2,
        y: 5,
        radiusM: 0.25,
      })
    }
    for (const agentIndex of [2, 3]) {
      service.requestEntry({
        agentIndex,
        pointId: 'fast',
        timeMs: 0,
        x: 8,
        y: 5,
        radiusM: 0.25,
      })
    }
    const atZero = service.advance(0, snap)
    expect(
      atZero.events.map((event) => [event.kind, event.agentIndex, event.timeMs]),
    ).toEqual([
      ['entry', 2, 0],
      ['entry', 0, 0],
    ])
    const at250 = service.advance(250, snap)
    expect(at250.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['entry', 3, 250],
    ])
    const at1000 = service.advance(1000, snap)
    expect(at1000.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['entry', 1, 1000],
    ])
  })

  it('даёт одинаковый результат при одинаковой последовательности запросов', () => {
    const rooms: RoomDefinition[] = [
      { pointId: 'room', position: { x: 5, y: 5 }, capacity: 3, throughput: 2 },
    ]
    const map = makeMap([makePoint('room', 5, 5, 3, 2)])
    const snap = snapshot(
      Array.from({ length: 5 }, () => ({ x: 5, y: 5 })),
    )
    const run = (): RoomAdvanceResult[] => {
      const service = new RoomService({ map, rooms })
      for (const agentIndex of [0, 1, 2, 3]) {
        service.requestEntry({
          agentIndex,
          pointId: 'room',
          timeMs: 0,
          x: 5,
          y: 5,
          radiusM: 0.25,
        })
      }
      const results: RoomAdvanceResult[] = []
      results.push(service.advance(0, snap))
      results.push(service.advance(500, snap))
      results.push(service.advance(1000, snap))
      service.requestExit(1, 2000)
      service.requestEntry({
        agentIndex: 4,
        pointId: 'room',
        timeMs: 2000,
        x: 5,
        y: 5,
        radiusM: 0.25,
      })
      results.push(service.advance(2000, snap))
      results.push(service.advance(2500, snap))
      return results
    }
    expect(run()).toEqual(run())
  })
})
