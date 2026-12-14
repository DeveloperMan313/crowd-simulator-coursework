import { describe, expect, it } from 'vitest'
import type { Vec2 } from '@/models/common'
import type { GroupEntity } from '@/models/group'
import type { MapEntity, MapObstacle, MapPoint } from '@/models/map'
import type { ScheduleEntity, ScheduleRecord } from '@/models/schedule'
import { parseLocalDateTime } from '@/models/time'
import { prepareNavigation } from '@/engine/navigation'
import {
  ScheduleRoomController,
  type ScheduleNavigationSource,
} from './index'

interface PointSpec {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly capacity?: number
  readonly throughput?: number
}

function makePoint(spec: PointSpec): MapPoint {
  return {
    id: spec.id,
    name: spec.id,
    position: { x: spec.x, y: spec.y },
    room: {
      capacity: spec.capacity ?? 500,
      throughput: spec.throughput ?? 2,
    },
  }
}

function makeMap(
  points: readonly PointSpec[],
  bounds = { x: 0, y: 0, width: 100, height: 100 },
  obstacles: readonly MapObstacle[] = [],
): MapEntity {
  return {
    id: 'map-1',
    name: 'Map',
    bounds,
    obstacles: [...obstacles],
    points: points.map(makePoint),
  }
}

function makeGroup(
  options: {
    id?: string
    speeds?: readonly number[]
    radii?: readonly number[]
    count?: number
  } = {},
): GroupEntity {
  const speeds = options.speeds ?? [1]
  const radii = options.radii ?? speeds.map(() => 0.25)
  const count = options.count ?? speeds.length
  return {
    id: options.id ?? 'group-1',
    name: options.id ?? 'group-1',
    members: Array.from({ length: count }, (_, index) => ({
      id: `agent-${index + 1}`,
      fullName: `Агент ${index + 1}`,
      radiusM: radii[index] ?? 0.25,
      maxSpeedMps: speeds[index] ?? 1,
      accelerationMps2: 1.5,
    })),
  }
}

function makeRecord(
  id: string,
  start: string,
  end: string,
  destinationPointId: string,
  date = '2026-05-01',
): ScheduleRecord {
  return {
    id,
    groupId: 'group-1',
    destinationPointId,
    interval: { start, end },
    rule: { kind: 'date', date },
  }
}

function makeSchedule(options: {
  records: ScheduleRecord[]
  start: string
  end: string
  count?: number
  startPointId?: string
  pathTimeMargin?: number
  groupId?: string
}): ScheduleEntity {
  return {
    id: 'schedule-1',
    name: 'Schedule',
    mapId: 'map-1',
    experiment: { start: options.start, end: options.end },
    groupBindings: [
      {
        groupId: options.groupId ?? 'group-1',
        startPointId: options.startPointId ?? 'start',
        count: options.count ?? 1,
      },
    ],
    records: options.records,
    settings: { pathTimeMargin: options.pathTimeMargin ?? 1.2 },
  }
}

interface NavigationCall {
  readonly goalPointId: string
  readonly x: number
  readonly y: number
}

function makeStubNavigation(
  lengthFor: (goalPointId: string, startPosition: Vec2) => number | null,
): {
  navigation: ScheduleNavigationSource
  calls: NavigationCall[]
} {
  const calls: NavigationCall[] = []
  return {
    calls,
    navigation: {
      maxRadiusM: 0.25,
      cellSizeM: 0.2,
      getRouteLength(goalPointId, startPosition) {
        calls.push({
          goalPointId,
          x: startPosition.x,
          y: startPosition.y,
        })
        return lengthFor(goalPointId, startPosition)
      },
    },
  }
}


function localTime(hourMinute: string, second = 0): number {
  return parseLocalDateTime(`2026-05-01T${hourMinute}`) + second * 1000
}

function positionsAt(
  points: readonly Vec2[],
): { x: Float64Array; y: Float64Array } {
  return {
    x: Float64Array.from(points.map((point) => point.x)),
    y: Float64Array.from(points.map((point) => point.y)),
  }
}

describe('ScheduleRoomController: отправление и кэш длин', () => {
  it('отправляет медленного раньше, сдвигает отправление при ожидании и кэширует L', () => {
    const map = makeMap([
      { id: 'start', x: 0, y: 0 },
      { id: 'room-a', x: 10, y: 0, throughput: 1000 },
    ])
    const groups = [makeGroup({ speeds: [1, 2] })]
    const schedule = makeSchedule({
      start: '2026-05-01T08:00',
      end: '2026-05-01T10:30',
      count: 2,
      records: [makeRecord('r-a', '09:00', '10:00', 'room-a')],
    })
    const stub = makeStubNavigation(() => 10)
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups,
      navigation: stub.navigation,
      waitEstimator: () => 0,
    })
    const startPositions = positionsAt([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ])
    const initial = controller.getInitialPhysicsState()
    expect(initial.goalPointIds).toEqual([null, null])
    expect(controller.getAgentState(0).status).toBe('waiting')

    const at47 = controller.advanceAt(
      localTime('08:59', 47),
      startPositions,
    )
    expect(at47.goalPointIds).toEqual([null, null])
    const at48 = controller.advanceAt(
      localTime('08:59', 48),
      startPositions,
    )
    expect(at48.goalPointIds).toEqual(['room-a', null])
    const at53 = controller.advanceAt(
      localTime('08:59', 53),
      startPositions,
    )
    expect(at53.goalPointIds).toEqual(['room-a', null])
    const at54 = controller.advanceAt(
      localTime('08:59', 54),
      startPositions,
    )
    expect(at54.goalPointIds).toEqual(['room-a', 'room-a'])
    expect(stub.calls).toHaveLength(1)

    const withWait = makeStubNavigation(() => 10)
    const waited = new ScheduleRoomController({
      map,
      schedule,
      groups,
      navigation: withWait.navigation,
      waitEstimator: () => 5,
    })
    expect(
      waited.advanceAt(
        localTime('08:59', 42),
        startPositions,
      ).goalPointIds,
    ).toEqual([null, null])
    expect(
      waited.advanceAt(
        localTime('08:59', 43),
        startPositions,
      ).goalPointIds,
    ).toEqual(['room-a', null])
    expect(
      waited.advanceAt(
        localTime('08:59', 48),
        startPositions,
      ).goalPointIds,
    ).toEqual(['room-a', null])
    expect(
      waited.advanceAt(
        localTime('08:59', 49),
        startPositions,
      ).goalPointIds,
    ).toEqual(['room-a', 'room-a'])

    const withMargin = new ScheduleRoomController({
      map,
      schedule,
      groups,
      navigation: makeStubNavigation(() => 10).navigation,
      waitEstimator: () => 0,
      pathTimeMargin: 2.4,
    })
    expect(withMargin.pathTimeMargin).toBe(2.4)
    expect(
      withMargin.advanceAt(
        localTime('08:59', 36),
        startPositions,
      ).goalPointIds,
    ).toEqual(['room-a', null])
  })
})

describe('ScheduleRoomController: раннее отправление 10:50 и ожидание между записями', () => {
  function makeTwoRoomSetup(throughputA = 1000): {
    map: MapEntity
    schedule: ScheduleEntity
    groups: GroupEntity[]
    stub: ReturnType<typeof makeStubNavigation>
  } {
    const map = makeMap([
      { id: 'start', x: 0, y: 10 },
      { id: 'room-a', x: 10, y: 10, throughput: throughputA },
      { id: 'room-b', x: 20, y: 10, throughput: 1000 },
    ])
    const schedule = makeSchedule({
      start: '2026-05-01T09:00',
      end: '2026-05-01T12:30',
      records: [
        makeRecord('r-a', '09:00', '11:00', 'room-a'),
        makeRecord('r-b', '11:00', '12:00', 'room-b'),
      ],
    })
    const stub = makeStubNavigation((goalPointId) => {
      if (goalPointId === 'room-a') return 10
      if (goalPointId === 'room-b') return 500
      return null
    })
    return { map, schedule, groups: [makeGroup()], stub }
  }

  it('снаружи меняет цель в 10:50, а внутри запрашивает выход и остаётся до доступного выхода', () => {
    const outsideSetup = makeTwoRoomSetup()
    const outside = new ScheduleRoomController({
      map: outsideSetup.map,
      schedule: outsideSetup.schedule,
      groups: outsideSetup.groups,
      navigation: outsideSetup.stub.navigation,
      waitEstimator: () => 0,
      period: { start: '2026-05-01T10:00', end: '2026-05-01T12:30' },
    })
    const outsidePositions = positionsAt([{ x: 0, y: 10 }])
    expect(outside.getInitialPhysicsState().goalPointIds).toEqual(['room-a'])
    expect(
      outside.advanceAt(
        localTime('10:49'),
        outsidePositions,
      ).goalPointIds,
    ).toEqual(['room-a'])
    expect(
      outside.advanceAt(
        localTime('10:50'),
        outsidePositions,
      ).goalPointIds,
    ).toEqual(['room-b'])
    expect(outside.getAgentState(0).status).toBe('moving')

    const insideSetup = makeTwoRoomSetup(0.01)
    const insideGroups = [makeGroup({ speeds: [1, 1] })]
    const inside = new ScheduleRoomController({
      map: insideSetup.map,
      schedule: makeSchedule({
        start: '2026-05-01T09:00',
        end: '2026-05-01T12:30',
        count: 2,
        records: [
          makeRecord('r-a', '09:00', '11:00', 'room-a'),
          makeRecord('r-b', '11:00', '12:00', 'room-b'),
        ],
      }),
      groups: insideGroups,
      navigation: insideSetup.stub.navigation,
      waitEstimator: () => 0,
    })
    const positions = positionsAt([
      { x: 10, y: 10 },
      { x: 10, y: 10 },
    ])
    const entered0 = inside.advanceAt(
      localTime('09:00'),
      positions,
    )
    expect(entered0.events.map((event) => [event.kind, event.agentIndex])).toEqual([
      ['entry', 0],
    ])
    const entered1 = inside.advanceAt(
      localTime('09:01', 40),
      positions,
    )
    expect(entered1.events.map((event) => [event.kind, event.agentIndex])).toEqual([
      ['entry', 1],
    ])
    expect(Array.from(inside.getCurrentActiveMask())).toEqual([0, 0])
    expect(inside.getAgentState(0).phase).toBe('inside')
    expect(inside.getAgentState(1).phase).toBe('inside')

    const at1049 = inside.advanceAt(
      localTime('10:49'),
      positions,
    )
    expect(at1049.events).toEqual([])
    expect(Array.from(at1049.activeMask)).toEqual([0, 0])
    expect(at1049.goalPointIds).toEqual([null, null])
    expect(inside.getAgentState(0).exitRequested).toBe(false)

    const at1050 = inside.advanceAt(
      localTime('10:50'),
      positions,
    )
    expect(inside.getAgentState(0).exitRequested).toBe(false)
    expect(inside.getAgentState(1).phase).toBe('inside')
    expect(inside.getAgentState(1).exitRequested).toBe(true)
    expect(at1050.events.map((event) => [event.kind, event.agentIndex, event.timeMs])).toEqual([
      ['exit', 0, localTime('10:50')],
    ])
    expect(Array.from(at1050.activeMask)).toEqual([1, 0])
    expect(at1050.goalPointIds).toEqual(['room-b', null])
    expect(at1050.exitPlacements).toHaveLength(1)
    expect(inside.rooms.getOccupancy('room-a')).toBe(1)
    expect(inside.rooms.getQueuedExitAgentIds('room-a')).toEqual([1])

    // Выход занят общей пропускной способностью до 10:51:40.
    const at1051 = inside.advanceAt(
      localTime('10:51'),
      positions,
    )
    expect(at1051.events).toEqual([])
    expect(inside.getAgentState(1).phase).toBe('inside')
    expect(inside.getAgentState(1).exitRequested).toBe(true)
    const at105140 = inside.advanceAt(
      localTime('10:51', 40),
      positions,
    )
    expect(at105140.events.map((event) => [event.kind, event.agentIndex])).toEqual([
      ['exit', 1],
    ])
    expect(Array.from(at105140.activeMask)).toEqual([1, 1])
    expect(at105140.goalPointIds).toEqual(['room-b', 'room-b'])
    expect(inside.rooms.getOccupancy('room-a')).toBe(0)
  })

  it('опоздавший агент продолжает текущий путь до времени следующего отправления', () => {
    const map = makeMap([
      { id: 'start', x: 0, y: 0 },
      { id: 'room-a', x: 10, y: 0 },
      { id: 'room-b', x: 20, y: 0 },
    ])
    const schedule = makeSchedule({
      start: '2026-05-01T09:00',
      end: '2026-05-01T12:30',
      records: [
        makeRecord('r-a', '09:00', '10:00', 'room-a'),
        makeRecord('r-b', '11:00', '12:00', 'room-b'),
      ],
    })
    const stub = makeStubNavigation((goalPointId) => {
      if (goalPointId === 'room-a') return 10
      if (goalPointId === 'room-b') return 500
      return null
    })
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [makeGroup()],
      navigation: stub.navigation,
      waitEstimator: () => 0,
    })
    const positions = positionsAt([{ x: 0, y: 0 }])
    expect(controller.getInitialPhysicsState().goalPointIds).toEqual(['room-a'])
    expect(
      controller.advanceAt(localTime('10:00'), positions).goalPointIds,
    ).toEqual(['room-a'])
    expect(
      controller.advanceAt(localTime('10:30'), positions).goalPointIds,
    ).toEqual(['room-a'])
    expect(
      controller.advanceAt(localTime('10:49'), positions).goalPointIds,
    ).toEqual(['room-a'])
    expect(
      controller.advanceAt(localTime('10:50'), positions).goalPointIds,
    ).toEqual(['room-b'])
  })

  it('конец интервала без следующего отправления не выселяет агента', () => {
    const map = makeMap([
      { id: 'start', x: 0, y: 0 },
      { id: 'room-a', x: 10, y: 0, throughput: 1000 },
    ])
    const schedule = makeSchedule({
      start: '2026-05-01T09:00',
      end: '2026-05-01T12:00',
      records: [makeRecord('r-a', '09:00', '11:00', 'room-a')],
    })
    const stub = makeStubNavigation(() => 10)
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [makeGroup()],
      navigation: stub.navigation,
      waitEstimator: () => 0,
    })
    const positions = positionsAt([{ x: 10, y: 0 }])
    controller.advanceAt(localTime('09:00'), positions)
    expect(controller.getAgentState(0).phase).toBe('inside')
    const at11 = controller.advanceAt(
      localTime('11:00'),
      positions,
    )
    expect(at11.events).toEqual([])
    expect(Array.from(at11.activeMask)).toEqual([0])
    expect(at11.goalPointIds).toEqual([null])
    expect(controller.getAgentState(0).phase).toBe('inside')
    expect(controller.getAgentState(0).exitRequested).toBe(false)
    const at1130 = controller.advanceAt(
      localTime('11:30'),
      positions,
    )
    expect(at1130.events).toEqual([])
    expect(controller.getAgentState(0).exitRequested).toBe(false)
  })
})

describe('ScheduleRoomController: старт внутри интервала', () => {
  it('считает порог следующей цели от фактической стартовой точки, а не от непосещённой комнаты', () => {
    const map = makeMap(
      [
        { id: 'start', x: 1, y: 2 },
        { id: 'room-a', x: 55, y: 2 },
        { id: 'room-b', x: 61, y: 2 },
      ],
      { x: 0, y: 0, width: 65, height: 8 },
    )
    const group = makeGroup({ speeds: [0.12] })
    const schedule = makeSchedule({
      start: '2026-05-01T10:50',
      end: '2026-05-01T12:00',
      records: [
        makeRecord('r-a', '10:00', '11:00', 'room-a'),
        makeRecord('r-b', '11:00', '11:50', 'room-b'),
      ],
    })
    const navigation = prepareNavigation({
      map,
      activeParticipants: group.members,
      goalPointIds: ['room-a', 'room-b'],
    })
    expect(
      navigation.getRouteLength('room-b', { x: 1, y: 2 }),
    ).toBeCloseTo(60, 6)
    expect(
      navigation.getRouteLength('room-b', { x: 55, y: 2 }),
    ).toBeCloseTo(6, 6)
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [group],
      navigation,
    })
    const initial = controller.getInitialPhysicsState()
    expect(Array.from(initial.x)).toEqual([1])
    expect(Array.from(initial.y)).toEqual([2])
    expect(initial.goalPointIds).toEqual(['room-b'])
  })

  it('запускает ночную запись на дате 0000-01-01 через локальный календарь', () => {
    const map = makeMap([
      { id: 'start', x: 2, y: 2 },
      { id: 'room-a', x: 5, y: 2 },
    ])
    const schedule = makeSchedule({
      start: '0000-01-01T00:00',
      end: '0000-01-02T00:30',
      records: [
        makeRecord('night', '23:30', '01:00', 'room-a', '0000-01-01'),
      ],
    })
    const stub = makeStubNavigation(() => 10)
    expect(
      () =>
        new ScheduleRoomController({
          map,
          schedule,
          groups: [makeGroup()],
          navigation: stub.navigation,
        }),
    ).not.toThrow()
  })

  it('запрашивает текущую цель, а ровно в момент следующего отправления — следующую', () => {
    const map = makeMap([
      { id: 'start', x: 0, y: 0 },
      { id: 'room-a', x: 10, y: 0 },
      { id: 'room-b', x: 20, y: 0 },
    ])
    const records = [
      makeRecord('r-a', '09:00', '11:00', 'room-a'),
      makeRecord('r-b', '11:00', '12:00', 'room-b'),
    ]
    const navFor = () =>
      makeStubNavigation((goalPointId) => {
        if (goalPointId === 'room-a') return 10
        if (goalPointId === 'room-b') return 500
        return null
      })
    const controllerAt = (start: string) =>
      new ScheduleRoomController({
        map,
        schedule: makeSchedule({
          start,
          end: '2026-05-01T12:30',
          records,
        }),
        groups: [makeGroup()],
        navigation: navFor().navigation,
        waitEstimator: () => 0,
      })
    expect(controllerAt('2026-05-01T10:00').getInitialPhysicsState().goalPointIds).toEqual([
      'room-a',
    ])
    expect(controllerAt('2026-05-01T10:49').getInitialPhysicsState().goalPointIds).toEqual([
      'room-a',
    ])
    expect(controllerAt('2026-05-01T10:50').getInitialPhysicsState().goalPointIds).toEqual([
      'room-b',
    ])
    expect(controllerAt('2026-05-01T10:55').getInitialPhysicsState().goalPointIds).toEqual([
      'room-b',
    ])
    const before = controllerAt('2026-05-01T08:30')
    expect(before.getInitialPhysicsState().goalPointIds).toEqual([null])
    expect(before.getAgentState(0).status).toBe('waiting')
    expect(
      before.advanceAt(
        localTime('08:59', 48),
        positionsAt([{ x: 0, y: 0 }]),
      ).goalPointIds,
    ).toEqual(['room-a'])
  })
})

describe('ScheduleRoomController: недостижимые цели', () => {
  it('считает именно агентов один раз и не делает индивидуальных запросов', () => {
    const map = makeMap([
      { id: 'start', x: 0, y: 0 },
      { id: 'room-a', x: 10, y: 0 },
    ])
    const schedule = makeSchedule({
      start: '2026-05-01T09:00',
      end: '2026-05-01T10:30',
      count: 3,
      records: [makeRecord('r-a', '09:00', '10:00', 'room-a')],
    })
    const stub = makeStubNavigation(() => null)
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [makeGroup({ speeds: [1, 1, 1, 1, 1] })],
      navigation: stub.navigation,
      waitEstimator: () => 0,
    })
    const positions = positionsAt([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ])
    expect(controller.unreachableAgentCount).toBe(3)
    expect(controller.unreachableAgentIds).toEqual([0, 1, 2])
    expect(controller.getInitialPhysicsState().goalPointIds).toEqual([
      'room-a',
      'room-a',
      'room-a',
    ])
    for (const index of [0, 1, 2]) {
      expect(controller.getAgentState(index).status).toBe('unreachable')
    }
    const tick = controller.advanceAt(
      localTime('09:00'),
      positions,
    )
    expect(tick.unreachableAgentCount).toBe(3)
    expect(tick.goalPointIds).toEqual(['room-a', 'room-a', 'room-a'])
    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0]).toEqual({ goalPointId: 'room-a', x: 0, y: 0 })
    controller.resetUnreachableCounter()
    expect(controller.unreachableAgentCount).toBe(0)
  })

  it('учитывает фактический радиус и отказ agent_too_small_for_common_approach без роста запросов', () => {
    const map = makeMap([
      { id: 'start', x: 5, y: 3 },
      { id: 'room-a', x: 0.08, y: 3 },
    ])
    const group = makeGroup({ speeds: [1, 1], radii: [0.2, 0.6] })
    const schedule = makeSchedule({
      start: '2026-05-01T10:00',
      end: '2026-05-01T11:00',
      count: 2,
      records: [makeRecord('r-a', '10:00', '11:00', 'room-a')],
    })
    const navigation = prepareNavigation({
      map,
      activeParticipants: group.members,
      goalPointIds: ['room-a'],
    })
    expect(
      navigation.sampleDirection('room-a', { x: 5, y: 3 }, 0.6).status,
    ).toBe('ok')
    expect(
      navigation.sampleDirection('room-a', { x: 5, y: 3 }, 0.2).reason,
    ).toBe('agent_too_small_for_common_approach')
    const calls: Array<{ id: string; radius: number | undefined }> = []
    const wrapped: ScheduleNavigationSource = {
      maxRadiusM: navigation.maxRadiusM,
      cellSizeM: navigation.cellSizeM,
      getRouteLength(id, from, radius) {
        calls.push({ id, radius })
        return navigation.getRouteLength(id, from, radius)
      },
    }
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [group],
      navigation: wrapped,
    })
    expect(controller.getAgentState(0).status).toBe('unreachable')
    expect(controller.getAgentState(1).status).toBe('moving')
    expect(controller.unreachableAgentCount).toBe(1)
    expect(controller.unreachableAgentIds).toEqual([0])
    const callsAfterStart = calls.length
    const positions = positionsAt([
      { x: 5, y: 3 },
      { x: 5, y: 3 },
    ])
    for (let tick = 0; tick < 10; tick += 1) {
      controller.advanceAt(localTime('10:00', tick), positions)
    }
    expect(controller.getAgentState(0).status).toBe('unreachable')
    expect(controller.unreachableAgentCount).toBe(1)
    expect(calls.length).toBe(callsAfterStart)
    expect(calls.some((call) => call.radius === 0.2)).toBe(true)
  })

  it('снимает устаревшую заявку входа, сохраняет агента на карте и принимает его при повторном подходе', () => {
    const map = makeMap([
      { id: 'start', x: 1, y: 2 },
      { id: 'room-a', x: 5, y: 2, capacity: 2, throughput: 2 },
    ])
    const schedule = makeSchedule({
      start: '2026-05-01T10:00',
      end: '2026-05-01T11:00',
      count: 3,
      records: [makeRecord('r-a', '10:00', '11:00', 'room-a')],
    })
    const stub = makeStubNavigation(() => 10)
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [makeGroup({ speeds: [1, 1, 1] })],
      navigation: stub.navigation,
      waitEstimator: () => 0,
    })
    const initialPositions = positionsAt([
      { x: 4.75, y: 2 },
      { x: 5.25, y: 2 },
      { x: 4, y: 2 },
    ])
    const first = controller.advanceAt(localTime('10:00'), initialPositions)
    expect(first.events.map((event) => [event.kind, event.agentIndex])).toEqual([
      ['entry', 0],
    ])
    expect(controller.rooms.getQueuedEntryAgentIds('room-a')).toEqual([1])

    const displaced = positionsAt([
      { x: 4.75, y: 2 },
      { x: 5.8, y: 2 },
      { x: 4.75, y: 2 },
    ])
    const busy = controller.advanceAt(localTime('10:00', 0.4), displaced)
    expect(busy.events).toEqual([])
    expect(controller.rooms.getQueuedEntryAgentIds('room-a')).toEqual([2])

    const release = controller.advanceAt(localTime('10:00', 0.5), displaced)
    expect(release.events.map((event) => [event.kind, event.agentIndex])).toEqual([
      ['entry', 2],
    ])
    expect(Array.from(release.activeMask)).toEqual([0, 1, 0])
    expect(controller.getAgentState(1).phase).toBe('on-map')
    expect(controller.rooms.getOccupancy('room-a')).toBe(2)
    expect(controller.rooms.getQueuedEntryAgentIds('room-a')).toEqual([])

    expect(controller.rooms.requestExit(0, localTime('10:00', 1))).toBe('queued')
    const approached = positionsAt([
      { x: 4.75, y: 2 },
      { x: 4.75, y: 2 },
      { x: 4.75, y: 2 },
    ])
    const exitTick = controller.advanceAt(localTime('10:00', 1), approached)
    expect(exitTick.events.map((event) => [event.kind, event.agentIndex])).toEqual([
      ['exit', 0],
    ])
    const reentered = controller.advanceAt(localTime('10:00', 1.5), approached)
    expect(reentered.events.map((event) => [event.kind, event.agentIndex])).toEqual([
      ['entry', 1],
    ])
    expect(Array.from(reentered.activeMask)).toEqual([1, 0, 0])
    expect(controller.rooms.getOccupancy('room-a')).toBe(2)
  })

  it('общее поле максимального радиуса делает недоступными и малых агентов', () => {
    const map = makeMap(
      [
        { id: 'start', x: 2, y: 2 },
        { id: 'room-a', x: 8, y: 2 },
      ],
      { x: 0, y: 0, width: 10, height: 4 },
      [
        {
          id: 'wall-lower',
          name: 'wall-lower',
          closed: false,
          vertices: [
            { x: 5, y: 0 },
            { x: 5, y: 1.5 },
          ],
        },
        {
          id: 'wall-upper',
          name: 'wall-upper',
          closed: false,
          vertices: [
            { x: 5, y: 2.5 },
            { x: 5, y: 4 },
          ],
        },
      ],
    )
    const navigation = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }, { radiusM: 0.6 }],
      goalPointIds: ['room-a'],
    })
    expect(
      navigation.getRouteLength('room-a', { x: 2, y: 2 }),
    ).toBeNull()
    navigation.resetCounters()
    const schedule = makeSchedule({
      start: '2026-05-01T09:00',
      end: '2026-05-01T10:30',
      count: 2,
      records: [makeRecord('r-a', '09:00', '10:00', 'room-a')],
    })
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [makeGroup({ speeds: [1, 1], radii: [0.2, 0.6] })],
      navigation,
      waitEstimator: () => 0,
    })
    expect(controller.unreachableAgentCount).toBe(2)
    expect(controller.getAgentStates().map((state) => state.status)).toEqual([
      'unreachable',
      'unreachable',
    ])
    // Общий запрос максимального радиуса и фактический запрос малого радиуса.
    expect(navigation.unreachableQueryCount).toBe(2)
  })

  it('учитывает допустимый локальный возврат малого агента, даже если общий маршрут null', () => {
    const map = makeMap(
      [
        { id: 'start', x: 0.3, y: 3 },
        { id: 'target', x: 4, y: 3 },
      ],
      { x: 0, y: 0, width: 12, height: 8 },
    )
    const group = makeGroup({ speeds: [2], radii: [0.2] })
    const schedule = makeSchedule({
      start: '2026-05-01T10:00',
      end: '2026-05-01T10:03',
      records: [makeRecord('r-a', '10:00', '10:02', 'target')],
    })
    const navigation = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.2 }, { radiusM: 0.6 }],
      goalPointIds: ['target'],
    })
    expect(navigation.getRouteLength('target', { x: 0.3, y: 3 })).toBeNull()
    expect(
      navigation.getRouteLength('target', { x: 0.3, y: 3 }, 0.2),
    ).toBeGreaterThan(0)
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [group],
      navigation,
    })
    expect(controller.getAgentState(0).status).toBe('moving')
    expect(controller.unreachableAgentCount).toBe(0)
    const positions = positionsAt([{ x: 0.3, y: 3 }])
    const tick = controller.advanceElapsed(0, positions)
    expect(tick.unreachableAgentCount).toBe(0)
    expect(tick.goalPointIds).toEqual(['target'])
    expect(controller.getAgentState(0).status).toBe('moving')
  })

  it('для раннего выхода у стены оценивает L от геометрически допустимой опорной позиции', () => {
    const map = makeMap(
      [
        { id: 'start', x: 1.5, y: 3 },
        { id: 'room-a', x: 4.9, y: 3, throughput: 2 },
        { id: 'room-b', x: 2, y: 3, throughput: 2 },
      ],
      { x: 0, y: 0, width: 12, height: 8 },
      [
        {
          id: 'wall',
          name: 'wall',
          closed: false,
          vertices: [
            { x: 5, y: 0 },
            { x: 5, y: 8 },
          ],
        },
      ],
    )
    const group = makeGroup({ speeds: [2], radii: [0.25] })
    const schedule = makeSchedule({
      start: '2026-05-01T10:00',
      end: '2026-05-01T10:03',
      records: [
        makeRecord('r-a', '10:00', '10:01', 'room-a'),
        makeRecord('r-b', '10:01', '10:02', 'room-b'),
      ],
    })
    const navigation = prepareNavigation({
      map,
      activeParticipants: group.members,
      goalPointIds: ['room-a', 'room-b'],
    })
    expect(
      navigation.getRouteLength('room-b', { x: 4.9, y: 3 }, 0.25),
    ).toBeNull()
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [group],
      navigation,
    })
    const atDoor = positionsAt([{ x: 4.9, y: 3 }])
    expect(
      controller.advanceElapsed(0, atDoor).events.map((event) => event.kind),
    ).toEqual(['entry'])
    let exitEvent: ReturnType<typeof controller.advanceElapsed>['events'][number] | undefined
    for (let tick = 1; tick <= 600 && !exitEvent; tick += 1) {
      const result = controller.advanceElapsed(tick / 10, atDoor)
      exitEvent = result.events.find((event) => event.kind === 'exit')
      if (exitEvent) {
        const placement = result.exitPlacements[0]!
        const actualLength = navigation.getRouteLength(
          'room-b',
          { x: placement.x, y: placement.y },
          0.25,
        )
        expect(actualLength).not.toBeNull()
        const expectedDeparture = 60 - (actualLength! / 2) * 1.2
        const exitAt = (exitEvent.timeMs - controller.periodStartMs) / 1000
        expect(exitAt).toBeLessThan(expectedDeparture + 0.100001)
        expect(exitAt).toBeCloseTo(58.4, 5)
      }
    }
    expect(exitEvent).toBeDefined()
  })

  it('после выхода у стены проверяет доступность из exitPlacements, а не из непроходимого центра двери', () => {
    const map = makeMap(
      [
        { id: 'start', x: 1.5, y: 3 },
        { id: 'room-a', x: 4.9, y: 3, throughput: 2 },
        { id: 'room-b', x: 2, y: 3, throughput: 2 },
      ],
      { x: 0, y: 0, width: 12, height: 8 },
      [
        {
          id: 'wall',
          name: 'wall',
          closed: false,
          vertices: [
            { x: 5, y: 0 },
            { x: 5, y: 8 },
          ],
        },
      ],
    )
    const group = makeGroup({ speeds: [2], radii: [0.25] })
    const schedule = makeSchedule({
      start: '2026-05-01T10:00',
      end: '2026-05-01T10:03',
      records: [
        makeRecord('r-a', '10:00', '10:01', 'room-a'),
        makeRecord('r-b', '10:01', '10:02', 'room-b'),
      ],
    })
    const navigation = prepareNavigation({
      map,
      activeParticipants: group.members,
      goalPointIds: ['room-a', 'room-b'],
    })
    expect(
      navigation.getRouteLength('room-b', { x: 4.9, y: 3 }, 0.25),
    ).toBeNull()
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [group],
      navigation,
    })
    const atDoor = positionsAt([{ x: 4.9, y: 3 }])
    const entered = controller.advanceElapsed(0, atDoor)
    expect(entered.events.map((event) => [event.kind, event.pointId])).toEqual([
      ['entry', 'room-a'],
    ])
    expect(controller.getAgentState(0).phase).toBe('inside')

    const exited = controller.advanceElapsed(60, atDoor)
    expect(exited.events.map((event) => [event.kind, event.pointId])).toEqual([
      ['exit', 'room-a'],
    ])
    expect(exited.exitPlacements).toHaveLength(1)
    const placement = exited.exitPlacements[0]!
    expect(
      navigation.getRouteLength('room-b', { x: placement.x, y: placement.y }, 0.25),
    ).not.toBeNull()
    expect(controller.getAgentState(0).phase).toBe('on-map')
    expect(controller.getAgentState(0).targetPointId).toBe('room-b')
    expect(controller.getAgentState(0).status).toBe('moving')
    expect(controller.unreachableAgentCount).toBe(0)
    expect(exited.unreachableAgentCount).toBe(0)
  })
})
