import { describe, expect, it } from 'vitest'
import type { GroupEntity } from '@/models/group'
import type { MapEntity, MapPoint } from '@/models/map'
import type { ScheduleEntity, ScheduleRecord } from '@/models/schedule'
import { parseLocalDateTime, weekdayFromDate } from '@/models/time'
import {
  expandScheduleOccurrences,
  groupOccurrencesByGroup,
  ruleMatchesDate,
} from './calendar'
import {
  createInitialAgentArrays,
  createScheduleAgents,
} from './roster'

function makePoint(id: string, x: number, y: number): MapPoint {
  return {
    id,
    name: id,
    position: { x, y },
    room: { capacity: 500, throughput: 2 },
  }
}

function makeMap(points: readonly MapPoint[]): MapEntity {
  return {
    id: 'map-1',
    name: 'Map',
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    obstacles: [],
    points: [...points],
  }
}

function makeGroup(
  speeds: readonly number[],
  id = 'group-1',
): GroupEntity {
  return {
    id,
    name: id,
    members: speeds.map((speed, index) => ({
      id: `agent-${index + 1}`,
      fullName: `Агент ${index + 1}`,
      radiusM: 0.25,
      maxSpeedMps: speed,
      accelerationMps2: 1.5,
    })),
  }
}

function makeSchedule(options: {
  records: ScheduleRecord[]
  start?: string
  end?: string
  count?: number
  startPointId?: string
  groupId?: string
}): ScheduleEntity {
  const groupId = options.groupId ?? 'group-1'
  return {
    id: 'schedule-1',
    name: 'Schedule',
    mapId: 'map-1',
    experiment: {
      start: options.start ?? '2026-05-02T00:30',
      end: options.end ?? '2026-05-04T16:00',
    },
    groupBindings: [
      {
        groupId,
        startPointId: options.startPointId ?? 'start',
        count: options.count ?? 1,
      },
    ],
    records: options.records,
    settings: { pathTimeMargin: 1.2 },
  }
}

function record(
  id: string,
  start: string,
  end: string,
  rule: ScheduleRecord['rule'],
  destinationPointId = 'room',
): ScheduleRecord {
  return {
    id,
    groupId: 'group-1',
    destinationPointId,
    interval: { start, end },
    rule,
  }
}

describe('локальный календарь расписаний', () => {
  it('разворачивает записи через полночь и правила без часового пояса', () => {
    const may2Weekday = weekdayFromDate('2026-05-02')
    const schedule = makeSchedule({
      records: [
        record('night', '23:30', '01:00', { kind: 'date', date: '2026-05-01' }),
        record('daily', '09:00', '10:00', { kind: 'daily' }),
        record('weekday', '12:00', '12:30', {
          kind: 'weekdays',
          weekdays: [may2Weekday],
        }),
        record('even', '14:00', '15:00', {
          kind: 'filter',
          expression: 'day % 2 == 0 && month == 5',
        }),
        record('range', '18:00', '19:00', {
          kind: 'dateRange',
          startDate: '2026-05-03',
          endDate: '2026-05-04',
        }),
      ],
    })
    const occurrences = expandScheduleOccurrences(schedule)
    const byRecord = (recordId: string) =>
      occurrences.filter((item) => item.recordId === recordId)

    const night = byRecord('night')
    expect(night).toHaveLength(1)
    expect(night[0]!.ruleDate).toBe('2026-05-01')
    expect(night[0]!.startMs).toBe(parseLocalDateTime('2026-05-01T23:30'))
    expect(night[0]!.endMs).toBe(parseLocalDateTime('2026-05-02T01:00'))

    expect(byRecord('daily').map((item) => item.ruleDate)).toEqual([
      '2026-05-02',
      '2026-05-03',
      '2026-05-04',
    ])
    expect(byRecord('weekday').map((item) => item.ruleDate)).toEqual([
      '2026-05-02',
    ])
    expect(byRecord('even').map((item) => item.ruleDate)).toEqual([
      '2026-05-02',
      '2026-05-04',
    ])
    // 4 мая интервал 18:00–19:00 уже вне периода, закончившегося в 16:00.
    expect(byRecord('range').map((item) => item.ruleDate)).toEqual([
      '2026-05-03',
    ])
    for (let index = 1; index < occurrences.length; index += 1) {
      const previous = occurrences[index - 1]!
      const current = occurrences[index]!
      expect(
        previous.startMs < current.startMs ||
          (previous.startMs === current.startMs &&
            previous.endMs < current.endMs) ||
          (previous.startMs === current.startMs &&
            previous.endMs === current.endMs &&
            previous.recordId <= current.recordId),
      ).toBe(true)
    }
    const grouped = groupOccurrencesByGroup(occurrences)
    expect(grouped.get('group-1')).toHaveLength(occurrences.length)
  })

  it('разворачивает ночную запись на первой поддерживаемой дате 0000-01-01', () => {
    const schedule = makeSchedule({
      start: '0000-01-01T00:00',
      end: '0000-01-02T00:30',
      records: [
        record('night', '23:30', '01:00', {
          kind: 'date',
          date: '0000-01-01',
        }),
      ],
    })
    const occurrences = expandScheduleOccurrences(schedule)
    expect(occurrences.map((item) => item.ruleDate)).toEqual(['0000-01-01'])
    expect(occurrences[0]!.startMs).toBe(parseLocalDateTime('0000-01-01T23:30'))
    expect(occurrences[0]!.endMs).toBe(parseLocalDateTime('0000-01-02T01:00'))
  })

  it('трогает фильтр только для пересекающих период дат и учитывает границы', () => {
    const schedule = makeSchedule({
      start: '2026-05-02T00:00',
      end: '2026-05-02T01:00',
      records: [
        record('late', '23:30', '01:00', { kind: 'date', date: '2026-05-01' }),
        record('outside', '02:00', '03:00', { kind: 'daily' }),
        record('lazy-true', '00:30', '00:45', {
          kind: 'filter',
          expression: 'true || 1',
        }),
        record('error-outside', '05:00', '06:00', {
          kind: 'filter',
          expression: 'true && 1',
        }),
      ],
    })
    expect(
      expandScheduleOccurrences(schedule).map((item) => item.recordId).sort(),
    ).toEqual(['late', 'lazy-true'])
    expect(ruleMatchesDate({ kind: 'filter', expression: 'weekday <= 7' }, '2026-05-02')).toBe(true)
    expect(expandScheduleOccurrences(schedule, {
      start: '2026-05-02T01:00',
      end: '2026-05-02T00:00',
    })).toEqual([])
  })

  it('формирует активных первых N в стартовых точках и начальные массивы', () => {
    const map = makeMap([
      makePoint('start', 5, 6),
      makePoint('room', 20, 20),
    ])
    const group = makeGroup([1, 2, 3, 4])
    const schedule = makeSchedule({
      start: '2026-05-01T08:00',
      end: '2026-05-01T12:00',
      count: 2,
      records: [
        record('r', '09:00', '10:00', { kind: 'date', date: '2026-05-01' }),
      ],
    })
    const agents = createScheduleAgents({ map, schedule, groups: [group] })
    expect(agents.map((agent) => agent.id)).toEqual(['agent-1', 'agent-2'])
    expect(agents.map((agent) => agent.startPosition)).toEqual([
      { x: 5, y: 6 },
      { x: 5, y: 6 },
    ])
    expect(group.members).toHaveLength(4)
    const initial = createInitialAgentArrays(agents)
    expect(Array.from(initial.x)).toEqual([5, 5])
    expect(Array.from(initial.y)).toEqual([6, 6])
    expect(Array.from(initial.vx)).toEqual([0, 0])
    expect(Array.from(initial.maxSpeedMps)).toEqual([1, 2])
    expect(Array.from(initial.activeMask)).toEqual([1, 1])
  })
})
