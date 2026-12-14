import { describe, expect, it } from 'vitest'
import { createScheduleAgents } from '@/engine/schedules'
import {
  GROUP_ID,
  SECOND_GROUP_ID,
  makeGroup,
  makeMap,
  makeSchedule,
} from '@/test/fixtures'
import { flattenScheduleAgentMembers } from './simulation-agents'

describe('flattenScheduleAgentMembers', () => {
  it('возвращает плоские объекты members в порядке createScheduleAgents и первые N участников', () => {
    const map = makeMap()
    const firstGroup = makeGroup({
      id: GROUP_ID,
      name: 'Первая',
      memberIds: ['a-1', 'a-2', 'a-3'],
    })
    const secondGroup = makeGroup({
      id: SECOND_GROUP_ID,
      name: 'Вторая',
      memberIds: ['b-1', 'b-2'],
    })
    const schedule = makeSchedule({
      groupId: GROUP_ID,
      count: 2,
      extraBindings: [
        {
          groupId: SECOND_GROUP_ID,
          startPointId: 'point-start',
          count: 1,
        },
      ],
      records: [
        {
          id: 'record-1',
          groupId: GROUP_ID,
          destinationPointId: 'point-room',
          interval: { start: '09:00', end: '10:00' },
          rule: { kind: 'date', date: '2026-05-01' },
        },
        {
          id: 'record-2',
          groupId: SECOND_GROUP_ID,
          destinationPointId: 'point-room',
          interval: { start: '09:00', end: '10:00' },
          rule: { kind: 'date', date: '2026-05-01' },
        },
      ],
    })

    const groups = [secondGroup, firstGroup]
    const expectedOrder = createScheduleAgents({
      map,
      schedule,
      groups,
    }).map((agent) => agent.id)
    expect(expectedOrder).toEqual(['a-1', 'a-2', 'b-1'])

    const flattened = flattenScheduleAgentMembers({ map, schedule, groups })
    expect(flattened.map((member) => member.id)).toEqual(expectedOrder)
    expect(flattened).toHaveLength(3)
    expect(flattened[0]).toBe(firstGroup.members[0])
    expect(flattened[1]).toBe(firstGroup.members[1])
    expect(flattened[2]).toBe(secondGroup.members[0])
    expect(flattened.every((member) => !('members' in member))).toBe(true)
  })

  it('возвращает пустой список при отсутствующей карте, расписании или ссылке', () => {
    const map = makeMap()
    const schedule = makeSchedule()
    expect(
      flattenScheduleAgentMembers({ map: null, schedule, groups: [] }),
    ).toEqual([])
    expect(
      flattenScheduleAgentMembers({ map, schedule: null, groups: [] }),
    ).toEqual([])
    expect(
      flattenScheduleAgentMembers({ map, schedule, groups: [] }),
    ).toEqual([])
  })
})
