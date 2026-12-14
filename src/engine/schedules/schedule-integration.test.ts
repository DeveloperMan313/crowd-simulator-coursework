import { describe, expect, it } from 'vitest'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'
import { parseLocalDateTime } from '@/models/time'
import { checkPosition } from '@/engine/geometry'
import { prepareNavigation } from '@/engine/navigation'
import {
  PhysicsWorld,
  sampleNavigationDirections,
  type PhysicsNavigationSource,
} from '@/engine/physics'
import {
  ScheduleRoomController,
  cloneStateWithExitPlacements,
} from './index'

function makeMap(): MapEntity {
  return {
    id: 'map-1',
    name: 'Map',
    bounds: { x: 0, y: 0, width: 12, height: 8 },
    obstacles: [],
    points: [
      {
        id: 'start',
        name: 'start',
        position: { x: 1, y: 2 },
        room: { capacity: 500, throughput: 2 },
      },
      {
        id: 'room-a',
        name: 'room-a',
        position: { x: 4, y: 2 },
        room: { capacity: 1, throughput: 2 },
      },
      {
        id: 'room-b',
        name: 'room-b',
        position: { x: 7, y: 2 },
        room: { capacity: 1, throughput: 2 },
      },
    ],
  }
}

function makeGroup(): GroupEntity {
  return {
    id: 'group-1',
    name: 'group-1',
    members: [
      {
        id: 'agent-1',
        fullName: 'Агент 1',
        radiusM: 0.25,
        maxSpeedMps: 10,
        accelerationMps2: 20,
      },
    ],
  }
}

function makeSchedule(): ScheduleEntity {
  return {
    id: 'schedule-1',
    name: 'Schedule',
    mapId: 'map-1',
    experiment: { start: '2026-05-01T09:00', end: '2026-05-01T09:02' },
    groupBindings: [{ groupId: 'group-1', startPointId: 'start', count: 1 }],
    records: [
      {
        id: 'r-a',
        groupId: 'group-1',
        destinationPointId: 'room-a',
        interval: { start: '09:00', end: '09:01' },
        rule: { kind: 'date', date: '2026-05-01' },
      },
      {
        id: 'r-b',
        groupId: 'group-1',
        destinationPointId: 'room-b',
        interval: { start: '09:01', end: '09:02' },
        rule: { kind: 'date', date: '2026-05-01' },
      },
    ],
    settings: { pathTimeMargin: 1.2 },
  }
}

describe('интеграция расписания, помещений, навигации и PhysicsWorld', () => {
  it('проводит агента в помещение, скрывает маской, выводит по расписанию и ведёт к следующей цели', () => {
    const map = makeMap()
    const group = makeGroup()
    const schedule = makeSchedule()
    const navigation = prepareNavigation({
      map,
      activeParticipants: [{ radiusM: 0.25 }],
      goalPointIds: ['room-a', 'room-b'],
    })
    const navigationSource: PhysicsNavigationSource = navigation
    const controller = new ScheduleRoomController({
      map,
      schedule,
      groups: [group],
      navigation,
    })
    const initial = controller.getInitialPhysicsState()
    expect(Array.from(initial.x)).toEqual([1])
    expect(Array.from(initial.y)).toEqual([2])
    expect(initial.goalPointIds).toEqual(['room-a'])

    const world = new PhysicsWorld({
      map,
      count: initial.count,
      parameters: {
        radiusM: initial.radiusM,
        maxSpeedMps: initial.maxSpeedMps,
        accelerationMps2: initial.accelerationMps2,
      },
      initialState: {
        x: initial.x,
        y: initial.y,
        vx: initial.vx,
        vy: initial.vy,
      },
    })

    const dt = 0.1
    const directionX = new Float64Array(1)
    const directionY = new Float64Array(1)
    let insideAStart = -1
    let insideAEnd = -1
    let insideTicks = 0
    let enteredB = -1
    let frozenX = Number.NaN
    let frozenY = Number.NaN
    let exitChecked = false
    const startMs = parseLocalDateTime('2026-05-01T09:00')

    for (let step = 0; step < 700; step += 1) {
      const elapsed = step * dt
      const before = world.state
      const result = controller.advanceAt(startMs + elapsed * 1000, {
        x: before.x,
        y: before.y,
      })
      if (result.exitPlacements.length > 0) {
        const resetState = cloneStateWithExitPlacements(
          before,
          result.exitPlacements,
        )
        world.reset(resetState)
        const placement = result.exitPlacements[0]!
        expect(
          checkPosition(map, { x: placement.x, y: placement.y }, 0.25).allowed,
        ).toBe(true)
        expect(result.activeMask[0]).toBe(1)
        expect(result.goalPointIds[0]).toBe('room-b')
        expect(controller.getAgentState(0).targetPointId).toBe('room-b')
        exitChecked = true
      }

      const current = world.state
      const state = controller.getAgentState(0)
      if (state.phase === 'inside') {
        if (state.insidePointId === 'room-a' && insideAStart < 0) {
          insideAStart = elapsed
          frozenX = current.x[0]!
          frozenY = current.y[0]!
        }
        if (state.insidePointId === 'room-a') {
          insideTicks += 1
          expect(result.activeMask[0]).toBe(0)
          expect(result.goalPointIds[0]).toBeNull()
          expect(current.x[0]).toBeCloseTo(frozenX, 9)
          expect(current.y[0]).toBeCloseTo(frozenY, 9)
        }
        if (state.insidePointId === 'room-b' && enteredB < 0) {
          enteredB = elapsed
        }
      } else if (insideAStart >= 0 && insideAEnd < 0) {
        insideAEnd = elapsed
      }

      sampleNavigationDirections(
        navigationSource,
        {
          count: 1,
          x: current.x,
          y: current.y,
          radiusM: initial.radiusM,
          goalPointIds: result.goalPointIds,
          active: result.activeMask,
        },
        directionX,
        directionY,
      )
      world.step({
        dt,
        navigation: { directionX, directionY },
        active: result.activeMask,
      })
    }

    expect(insideAStart).toBeGreaterThanOrEqual(0)
    expect(insideAStart).toBeLessThan(2)
    expect(insideAEnd).toBeGreaterThan(59)
    expect(insideAEnd).toBeLessThan(60.5)
    expect(insideTicks).toBeGreaterThan(500)
    expect(exitChecked).toBe(true)
    expect(enteredB).toBeGreaterThan(60)
    expect(enteredB).toBeLessThan(62)
    expect(controller.unreachableAgentCount).toBe(0)
  })
})
