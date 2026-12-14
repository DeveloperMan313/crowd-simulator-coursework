import { describe, expect, it } from 'vitest'
import {
  FilterExpressionError,
  evaluateFilterExpression,
  getFilterExpressionError,
  isValidFilterExpression,
} from './filter'
import { selectActiveMembers } from './group'
import {
  findScheduleConflicts,
  listRuleDatesInPeriod,
  validateDataset,
  validateExperimentContext,
  validateGroupMembership,
  validateMapContext,
  validateScheduleContext,
} from './validation'
import { getMissingGroupIds, isReadyForSimulation } from './diagnostics'
import type { ScheduleEntity } from './schedule'
import {
  GROUP_ID,
  MAP_ID,
  ROOM_POINT_ID,
  SECOND_GROUP_ID,
  START_POINT_ID,
  makeGroup,
  makeMap,
  makeRecord,
  makeSchedule,
} from '@/test/fixtures'

describe('фильтр расписания', () => {
  it('вычисляет безопасное арифметико-логическое выражение', () => {
    const context = { year: 2026, month: 5, day: 4, weekday: 1 }
    expect(evaluateFilterExpression('weekday >= 1 && weekday <= 5', context)).toBe(true)
    expect(evaluateFilterExpression('(day + 2) * 3 == 18 && month != 6', context)).toBe(true)
    expect(evaluateFilterExpression('day % 2 == 1', context)).toBe(false)
    expect(evaluateFilterExpression('!false', context)).toBe(true)
  })

  it('сохраняет короткое замыкание && и || и проверяет типы только вычисленных операндов', () => {
    const context = { year: 2026, month: 5, day: 4, weekday: 1 }
    expect(evaluateFilterExpression('false && 1', context)).toBe(false)
    expect(evaluateFilterExpression('true || 1', context)).toBe(true)
    expect(evaluateFilterExpression('false && (1 / 0 == 0)', context)).toBe(false)
    expect(evaluateFilterExpression('true || (1 / 0 == 0)', context)).toBe(true)
    expect(() => evaluateFilterExpression('true && 1', context)).toThrow(FilterExpressionError)
    expect(() => evaluateFilterExpression('false || 1', context)).toThrow(FilterExpressionError)
    expect(() => evaluateFilterExpression('false || (1 / 0 == 0)', context)).toThrow(
      FilterExpressionError,
    )
  })

  it.each([
    'window.location',
    'globalThis.alert(1)',
    'eval(1)',
    'Function("return 1")()',
    'day.constructor',
    'process.exit()',
    'day = 1',
    'day[0]',
    'unknownVariable == 1',
    `'строка'`,
    'day; day',
    '',
  ])('отклоняет небезопасное или некорректное выражение %s', (expression) => {
    expect(isValidFilterExpression(expression)).toBe(false)
    expect(getFilterExpressionError(expression)).not.toBeNull()
  })

  it('не даёт вычислять выражение, возвращающее не логическое значение или с делением на ноль', () => {
    const context = { year: 2026, month: 5, day: 4, weekday: 1 }
    expect(() => evaluateFilterExpression('day + 1', context)).toThrow(FilterExpressionError)
    expect(() => evaluateFilterExpression('10 / (day - 4) > 1', context)).toThrow(
      FilterExpressionError,
    )
  })
})

describe('состав группы и первые N участников', () => {
  it('возвращает префикс порядка без изменения группы', () => {
    const group = makeGroup()
    const before = structuredClone(group)

    const firstTwo = selectActiveMembers(group, 2)
    expect(firstTwo.map((member) => member.id)).toEqual(['agent-1', 'agent-2'])
    expect(group).toEqual(before)

    const all = selectActiveMembers(group, 3)
    expect(all.map((member) => member.id)).toEqual(['agent-1', 'agent-2', 'agent-3'])
    expect(group.members.map((member) => member.id)).toEqual(['agent-1', 'agent-2', 'agent-3'])
  })
})

describe('ссылки и предметные ограничения', () => {
  it('различает отсутствующую карту, точки и группы', () => {
    const schedule = makeSchedule()

    const missingMap = validateScheduleContext(schedule, {
      map: undefined,
      groups: [makeGroup()],
    })
    expect(missingMap.map((item) => item.code)).toContain('MISSING_MAP')

    const map = makeMap({ omitPointIds: [START_POINT_ID, ROOM_POINT_ID] })
    const missingPoints = validateScheduleContext(schedule, {
      map,
      groups: [makeGroup()],
    })
    expect(missingPoints.find((item) => item.code === 'MISSING_START_POINT')?.referenceId).toBe(
      START_POINT_ID,
    )
    expect(
      missingPoints.find((item) => item.code === 'MISSING_DESTINATION_POINT')?.referenceId,
    ).toBe(ROOM_POINT_ID)

    const missingGroups = validateScheduleContext(schedule, {
      map: makeMap(),
      groups: [],
    })
    expect(getMissingGroupIds(missingGroups)).toEqual([GROUP_ID])
    expect(
      missingGroups.find((item) => item.code === 'MISSING_GROUP')?.referenceId,
    ).toBe(GROUP_ID)

    const smallGroup = makeGroup({ memberCount: 1 })
    const tooMany = validateScheduleContext(makeSchedule({ count: 2 }), {
      map: makeMap(),
      groups: [smallGroup],
    })
    expect(tooMany.find((item) => item.code === 'GROUP_COUNT_EXCEEDS_MEMBERS')?.details).toEqual({
      count: 2,
      available: 1,
    })
  })

  it('не считает валидный сценарий конфликтным и не блокирует его', () => {
    const result = validateExperimentContext({
      map: makeMap(),
      schedule: makeSchedule(),
      groups: [makeGroup()],
    })
    expect(result.diagnostics).toEqual([])
    expect(result.ready).toBe(true)
  })

  it('выявляет точку вне границ карты и агента в двух группах', () => {
    const map = makeMap()
    map.points[0]!.position.x = 200
    const outside = validateMapContext(map)
    expect(outside.map((item) => item.code)).toEqual(['POINT_OUTSIDE_BOUNDS'])

    const first = makeGroup()
    const duplicate = makeGroup({ id: SECOND_GROUP_ID, memberIds: ['agent-1'] })
    const duplicates = validateGroupMembership([first, duplicate])
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]?.code).toBe('DUPLICATE_AGENT_ID')
    expect(duplicates[0]?.details).toEqual({ groupIds: [GROUP_ID, SECOND_GROUP_ID] })
  })

  it('выявляет точки на стене, границе и внутри заполненного препятствия с путём и ID', () => {
    const onWall = makeMap()
    onWall.points[0]!.position = { x: 35, y: 30 }
    const wallDiagnostics = validateMapContext(onWall)
    expect(wallDiagnostics).toEqual([
      expect.objectContaining({
        code: 'POINT_ON_WALL',
        severity: 'error',
        entityKind: 'map',
        entityId: MAP_ID,
        field: 'points.0.position',
        referenceId: START_POINT_ID,
        details: { obstacleId: 'wall-1' },
      }),
    ])

    const onBoundary = makeMap()
    onBoundary.points[0]!.position = { x: 0, y: 5 }
    const boundaryDiagnostics = validateMapContext(onBoundary)
    expect(boundaryDiagnostics).toEqual([
      expect.objectContaining({
        code: 'POINT_ON_BOUNDARY',
        field: 'points.0.position',
        referenceId: START_POINT_ID,
      }),
    ])

    const inObstacle = makeMap()
    inObstacle.points[0]!.position = { x: 62.5, y: 61.5 }
    const obstacleDiagnostics = validateMapContext(inObstacle)
    expect(obstacleDiagnostics).toEqual([
      expect.objectContaining({
        code: 'POINT_IN_OBSTACLE',
        field: 'points.0.position',
        referenceId: START_POINT_ID,
        details: { obstacleId: 'obstacle-1' },
      }),
    ])

    const readiness = validateExperimentContext({
      map: onWall,
      schedule: makeSchedule(),
      groups: [makeGroup()],
    })
    expect(readiness.ready).toBe(false)
    expect(
      readiness.diagnostics.find((item) => item.code === 'POINT_ON_WALL')?.referenceId,
    ).toBe(START_POINT_ID)
  })

  it('не отклоняет корректную карту с пересечениями и самопересечением контура', () => {
    const map = makeMap()
    map.obstacles = [
      {
        id: 'wall-a',
        name: 'Стена A',
        closed: false,
        vertices: [
          { x: 30, y: 30 },
          { x: 40, y: 40 },
        ],
      },
      {
        id: 'wall-b',
        name: 'Стена B',
        closed: false,
        vertices: [
          { x: 30, y: 40 },
          { x: 40, y: 30 },
        ],
      },
      {
        id: 'bowtie',
        name: 'Самопересечение',
        closed: true,
        vertices: [
          { x: 60, y: 60 },
          { x: 70, y: 70 },
          { x: 60, y: 70 },
          { x: 70, y: 60 },
        ],
      },
    ]

    expect(validateMapContext(map)).toEqual([])
    const readiness = validateExperimentContext({
      map,
      schedule: makeSchedule(),
      groups: [makeGroup()],
    })
    expect(readiness.diagnostics).toEqual([])
    expect(readiness.ready).toBe(true)
  })
})

describe('конфликты интервалов расписания', () => {
  it('учитывает переход через полночь и только пересечение в пределах запуска', () => {
    const schedule = makeSchedule({
      experiment: { start: '2026-05-01T00:00', end: '2026-05-02T12:00' },
      records: [
        makeRecord({
          id: 'night-daily',
          interval: { start: '23:30', end: '01:00' },
          rule: { kind: 'daily' },
        }),
        makeRecord({
          id: 'next-day',
          interval: { start: '00:30', end: '02:00' },
          rule: { kind: 'date', date: '2026-05-02' },
        }),
      ],
    })

    const inPeriod = findScheduleConflicts(schedule, schedule.experiment)
    expect(inPeriod.map((item) => item.code)).toContain('INTERVAL_CONFLICT')

    const outsidePeriod = findScheduleConflicts(schedule, {
      start: '2026-05-03T08:00',
      end: '2026-05-03T20:00',
    })
    expect(outsidePeriod.map((item) => item.code)).not.toContain('INTERVAL_CONFLICT')
  })

  it('применяет все виды правил: дату, ежедневное, дни недели, диапазон и фильтр', () => {
    const period = { start: '2026-05-01T00:00', end: '2026-05-07T23:59' }

    const records = [
      makeRecord({ id: 'date', rule: { kind: 'date', date: '2026-05-02' } }),
      makeRecord({ id: 'daily', rule: { kind: 'daily' } }),
      makeRecord({ id: 'weekdays', rule: { kind: 'weekdays', weekdays: [1] } }),
      makeRecord({
        id: 'range',
        rule: { kind: 'dateRange', startDate: '2026-05-03', endDate: '2026-05-04' },
      }),
      makeRecord({
        id: 'filter',
        rule: { kind: 'filter', expression: 'weekday >= 1 && weekday <= 6' },
      }),
    ]

    const schedule: ScheduleEntity = makeSchedule({ experiment: period, records })

    expect(listRuleDatesInPeriod(schedule, 'date', period)).toEqual(['2026-05-02'])
    expect(listRuleDatesInPeriod(schedule, 'daily', period)).toEqual([
      '2026-05-01',
      '2026-05-02',
      '2026-05-03',
      '2026-05-04',
      '2026-05-05',
      '2026-05-06',
      '2026-05-07',
    ])
    expect(listRuleDatesInPeriod(schedule, 'weekdays', period)).toEqual([
      '2026-05-04',
    ])
    expect(listRuleDatesInPeriod(schedule, 'range', period)).toEqual([
      '2026-05-03',
      '2026-05-04',
    ])
    const filterDates = listRuleDatesInPeriod(schedule, 'filter', period)
    expect(filterDates).toContain('2026-05-04')
    expect(filterDates).not.toContain('2026-05-03')
  })

  it('не вычисляет фильтр для интервалов вне окна запуска и учитывает прошлую ночь только при пересечении', () => {
    const map = makeMap()
    const groups = [makeGroup()]
    const filterRecord = makeRecord({
      id: 'filtered',
      interval: { start: '09:00', end: '10:00' },
      rule: { kind: 'filter', expression: '10 / (day - 1) > 1' },
    })

    const daytime = makeSchedule({
      experiment: { start: '2026-05-02T08:00', end: '2026-05-02T20:00' },
      records: [filterRecord],
    })
    expect(validateScheduleContext(daytime, { map, groups })).toEqual([])

    const afterEnd = makeSchedule({
      experiment: { start: '2026-05-01T00:00', end: '2026-05-01T08:00' },
      records: [filterRecord],
    })
    expect(validateScheduleContext(afterEnd, { map, groups })).toEqual([])

    const night = makeSchedule({
      experiment: { start: '2026-05-02T00:30', end: '2026-05-02T02:00' },
      records: [
        makeRecord({
          id: 'night-filter',
          interval: { start: '23:30', end: '01:00' },
          rule: { kind: 'filter', expression: '10 / (day - 1) > 1' },
        }),
      ],
    })
    const nightDiagnostics = validateScheduleContext(night, { map, groups })
    expect(nightDiagnostics.map((item) => item.code)).toContain('FILTER_EVALUATION_ERROR')
  })

  it('корректно учитывает предыдущий день ночной записи на границе 0100 года', () => {
    const schedule = makeSchedule({
      experiment: { start: '0100-01-01T00:00', end: '0100-01-02T00:00' },
      records: [
        makeRecord({
          id: 'night-daily',
          interval: { start: '23:30', end: '01:00' },
          rule: { kind: 'daily' },
        }),
        makeRecord({
          id: 'boundary-day',
          interval: { start: '00:30', end: '02:00' },
          rule: { kind: 'date', date: '0100-01-01' },
        }),
      ],
    })

    const conflicts = findScheduleConflicts(schedule, schedule.experiment)
    const conflict = conflicts.find((item) => item.code === 'INTERVAL_CONFLICT')
    expect(conflict).toBeDefined()
    expect(conflict?.details?.overlapStart).toBe('0100-01-01T00:30')
    expect(conflict?.details?.overlapEnd).toBe('0100-01-01T01:00')
  })

  it('возвращает PERIOD_INVALID для некорректного периода вместо исключения', () => {
    const schedule = makeSchedule()
    schedule.experiment.start = '2026-02-30T10:00'
    expect(() =>
      validateScheduleContext(schedule, { map: makeMap(), groups: [makeGroup()] }),
    ).not.toThrow()
    const diagnostics = validateScheduleContext(schedule, {
      map: makeMap(),
      groups: [makeGroup()],
    })
    expect(diagnostics.map((item) => item.code)).toContain('PERIOD_INVALID')
  })

  it('сообщает о конфликте через диагностику с датами пересечения', () => {
    const conflict = getMissingGroupIds([])
    expect(conflict).toEqual([])

    const map = makeMap()
    const groups = [makeGroup()]
    const schedule = makeSchedule({
      records: [
        makeRecord({ id: 'first', interval: { start: '09:00', end: '10:00' } }),
        makeRecord({
          id: 'second',
          interval: { start: '09:30', end: '10:30' },
          destinationPointId: START_POINT_ID,
        }),
      ],
    })

    const diagnostics = validateScheduleContext(schedule, { map, groups })
    const intervalConflicts = diagnostics.filter((item) => item.code === 'INTERVAL_CONFLICT')
    expect(intervalConflicts).toHaveLength(1)
    expect(intervalConflicts[0]?.details?.recordIds).toEqual(['first', 'second'])
    expect(intervalConflicts[0]?.details?.overlapStart).toBe('2026-05-01T09:30')
    expect(intervalConflicts[0]?.details?.overlapEnd).toBe('2026-05-01T10:00')
    expect(isReadyForSimulation(diagnostics)).toBe(false)
  })
})

describe('проверка набора сущностей', () => {
  it('находит недействительные ссылки после замены карты и группы', () => {
    const mapWithoutRoom = makeMap({ omitPointIds: [ROOM_POINT_ID] })
    const schedule = makeSchedule()
    const dataset = validateDataset({
      maps: [mapWithoutRoom],
      groups: [makeGroup({ memberCount: 1 })],
      schedules: [schedule],
    })
    const codes = dataset.map((item) => item.code)
    expect(codes).toContain('MISSING_DESTINATION_POINT')
    expect(codes).toContain('GROUP_COUNT_EXCEEDS_MEMBERS')
    expect(codes).not.toContain('MISSING_MAP')
    expect(MAP_ID).toBe(mapWithoutRoom.id)
  })
})
