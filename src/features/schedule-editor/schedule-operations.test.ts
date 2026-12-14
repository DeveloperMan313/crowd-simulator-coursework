import { describe, expect, it } from 'vitest'
import type { ScheduleEntity } from '@/models/schedule'
import {
  GROUP_ID,
  ROOM_POINT_ID,
  START_POINT_ID,
  makeGroup,
  makeSchedule,
} from '@/test/fixtures'
import {
  addBindingForGroup,
  addRecord,
  applyExperimentPeriod,
  changeScheduleMap,
  createScheduleCopy,
  filterGroupsByName,
  isAutoExperimentPeriod,
  isCrossMidnightInterval,
  relinkGroup,
  removeBinding,
  removeRecord,
  setBindingCount,
  setBindingStartPoint,
  setRecordDestinationPoint,
  setRecordInterval,
  setRecordRule,
  shiftAutoExperimentEnd,
  updateRecord,
} from './schedule-operations'

describe('операции редактора расписаний', () => {
  it('ищет группы по имени без учёта регистра и не подменяет одноимённые по имени', () => {
    const first = makeGroup({ id: 'group-a', name: 'Посетители', memberIds: ['a-1'] })
    const second = makeGroup({ id: 'group-b', name: 'Посетители', memberIds: ['b-1'] })
    const other = makeGroup({ id: 'group-c', name: 'Сотрудники', memberIds: ['c-1'] })
    const found = filterGroupsByName([first, second, other], '  посет ')
    expect(found.map((group) => group.id)).toEqual(['group-a', 'group-b'])
    expect(found.map((group) => group.id)).not.toContain('group-c')
  })

  it('меняет карту, очищает все ссылки на точки и не мутирует оригинал', () => {
    const schedule = makeSchedule({
      records: [
        {
          id: 'record-1',
          groupId: GROUP_ID,
          destinationPointId: ROOM_POINT_ID,
          interval: { start: '23:30', end: '01:00' },
          rule: { kind: 'weekdays', weekdays: [1, 2] },
        },
      ],
    })
    const originalJson = JSON.stringify(schedule)
    const changed = changeScheduleMap(schedule, 'map-2')

    expect(JSON.stringify(schedule)).toBe(originalJson)
    expect(changed.id).toBe(schedule.id)
    expect(changed.mapId).toBe('map-2')
    expect(changed.groupBindings[0]?.startPointId).toBe('')
    expect(changed.records[0]?.destinationPointId).toBe('')
    expect(changed.records[0]?.interval).toEqual({ start: '23:30', end: '01:00' })
    expect(changed.records[0]?.rule).toEqual({ kind: 'weekdays', weekdays: [1, 2] })

    const copy = createScheduleCopy(schedule, 'schedule-copy', 'map-2')
    expect(copy.id).toBe('schedule-copy')
    expect(copy.mapId).toBe('map-2')
    expect(copy.name).toContain('копия')
    expect(copy.groupBindings[0]?.startPointId).toBe('')
    expect(copy.records[0]?.destinationPointId).toBe('')
    expect(JSON.stringify(schedule)).toBe(originalJson)
    expect(copy).not.toBe(schedule)
    expect(copy.records[0]).not.toBe(schedule.records[0])
  })

  it('привязывает, переназначает и отвязывает группы по ID, сохраняя состав групп', () => {
    const group = makeGroup({ id: 'group-1', name: 'Посетители', memberCount: 4 })
    const groupSnapshot = JSON.stringify(group)
    let schedule: ScheduleEntity = {
      ...makeSchedule({ records: [] }),
      groupBindings: [],
    }

    schedule = addBindingForGroup(schedule, group.id, group.members.length)
    expect(schedule.groupBindings).toHaveLength(1)
    expect(schedule.groupBindings[0]).toMatchObject({
      groupId: group.id,
      startPointId: '',
      count: 4,
    })
    expect(JSON.stringify(group)).toBe(groupSnapshot)

    schedule = setBindingStartPoint(schedule, group.id, START_POINT_ID)
    expect(schedule.groupBindings[0]?.startPointId).toBe(START_POINT_ID)

    schedule = setBindingCount(schedule, group.id, 1)
    expect(schedule.groupBindings[0]?.count).toBe(1)
    expect(setBindingCount(schedule, group.id, 0)).toBe(schedule)
    expect(JSON.stringify(group)).toBe(groupSnapshot)

    schedule = setBindingCount(schedule, group.id, 4)
    expect(schedule.groupBindings[0]?.count).toBe(4)
    expect(JSON.stringify(group)).toBe(groupSnapshot)

    schedule = addRecord(schedule, 'record-a', {
      groupId: group.id,
      destinationPointId: ROOM_POINT_ID,
    })
    const relinked = relinkGroup(schedule, group.id, 'group-2')
    expect(relinked.groupBindings[0]?.groupId).toBe('group-2')
    expect(relinked.records[0]?.groupId).toBe('group-2')

    const removed = removeBinding(relinked, 'group-2')
    expect(removed.groupBindings).toEqual([])
    expect(removed.records).toEqual([])
  })

  it('добавляет и правит записи, включая переход через полночь', () => {
    let schedule = makeSchedule({ records: [] })
    schedule = addRecord(schedule, 'record-new')
    expect(schedule.records).toHaveLength(1)
    const record = schedule.records[0]!
    expect(record).toMatchObject({
      id: 'record-new',
      groupId: GROUP_ID,
      destinationPointId: '',
      interval: { start: '09:00', end: '10:00' },
      rule: { kind: 'date', date: '2026-05-01' },
    })

    schedule = setRecordDestinationPoint(schedule, 'record-new', ROOM_POINT_ID)
    schedule = setRecordInterval(schedule, 'record-new', 'start', '23:30')
    schedule = setRecordInterval(schedule, 'record-new', 'end', '01:00')
    schedule = setRecordRule(schedule, 'record-new', { kind: 'daily' })
    expect(schedule.records[0]?.destinationPointId).toBe(ROOM_POINT_ID)
    expect(schedule.records[0]?.interval).toEqual({ start: '23:30', end: '01:00' })
    expect(isCrossMidnightInterval(schedule.records[0]!.interval)).toBe(true)
    expect(schedule.records[0]?.rule).toEqual({ kind: 'daily' })

    const unchanged = updateRecord(schedule, 'record-new', (current) => ({
      ...current,
      id: 'changed-id',
    }))
    expect(unchanged.records[0]?.id).toBe('record-new')

    schedule = removeRecord(schedule, 'record-new')
    expect(schedule.records).toEqual([])
  })

  it('автоподставляет конец периода и позволяет ручную правку', () => {
    const schedule = makeSchedule({
      experiment: { start: '2026-05-01T08:00', end: '2026-05-02T08:00' },
    })
    const autoPeriod = schedule.experiment
    expect(isAutoExperimentPeriod(autoPeriod)).toBe(true)
    expect(
      shiftAutoExperimentEnd(autoPeriod, '2026-05-03T09:30'),
    ).toBe('2026-05-04T09:30')

    const manualPeriod = {
      start: '2026-05-01T08:00',
      end: '2026-05-04T12:00',
    }
    expect(isAutoExperimentPeriod(manualPeriod)).toBe(false)
    expect(
      shiftAutoExperimentEnd(manualPeriod, '2026-05-02T09:00'),
    ).toBe('2026-05-04T12:00')

    const applied = applyExperimentPeriod(
      schedule,
      '2026-05-01T08:00',
      '2026-05-04T12:00',
    )
    expect(applied.ok).toBe(true)
    if (applied.ok) {
      expect(applied.schedule.experiment).toEqual({
        start: '2026-05-01T08:00',
        end: '2026-05-04T12:00',
      })
    }

    const invalidFormat = applyExperimentPeriod(
      schedule,
      '2026-05-01 08:00',
      '2026-05-02T08:00',
    )
    expect(invalidFormat.ok).toBe(false)
    const invalidOrder = applyExperimentPeriod(
      schedule,
      '2026-05-02T08:00',
      '2026-05-02T08:00',
    )
    expect(invalidOrder.ok).toBe(false)
  })
})
