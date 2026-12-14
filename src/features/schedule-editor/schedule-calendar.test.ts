import { describe, expect, it } from 'vitest'
import { makeSchedule } from '@/test/fixtures'
import { buildScheduleCalendarPreview } from './schedule-calendar'

describe('плитки дней расписания', () => {
  it('применяет все виды календарных правил через существующую проверку дат', () => {
    const schedule = makeSchedule({
      experiment: {
        start: '2026-05-01T08:00',
        end: '2026-05-08T12:00',
      },
      records: [
        {
          id: 'rec-date',
          groupId: 'group-1',
          destinationPointId: 'point-room',
          interval: { start: '09:00', end: '10:00' },
          rule: { kind: 'date', date: '2026-05-02' },
        },
        {
          id: 'rec-daily',
          groupId: 'group-1',
          destinationPointId: 'point-room',
          interval: { start: '10:00', end: '11:00' },
          rule: { kind: 'daily' },
        },
        {
          id: 'rec-weekdays',
          groupId: 'group-1',
          destinationPointId: 'point-room',
          interval: { start: '11:00', end: '12:00' },
          rule: { kind: 'weekdays', weekdays: [1] },
        },
        {
          id: 'rec-range',
          groupId: 'group-1',
          destinationPointId: 'point-room',
          interval: { start: '12:00', end: '13:00' },
          rule: {
            kind: 'dateRange',
            startDate: '2026-05-03',
            endDate: '2026-05-05',
          },
        },
        {
          id: 'rec-filter',
          groupId: 'group-1',
          destinationPointId: 'point-room',
          interval: { start: '13:00', end: '14:00' },
          rule: {
            kind: 'filter',
            expression: 'weekday <= 5 && day % 2 == 0',
          },
        },
      ],
    })

    const preview = buildScheduleCalendarPreview(schedule, { maxDays: 62 })
    const datesFor = (recordId: string) =>
      preview.days
        .filter((day) =>
          day.occurrences.some((occurrence) => occurrence.recordId === recordId),
        )
        .map((day) => day.date)

    expect(datesFor('rec-date')).toEqual(['2026-05-02'])
    expect(datesFor('rec-daily')).toEqual([
      '2026-05-01',
      '2026-05-02',
      '2026-05-03',
      '2026-05-04',
      '2026-05-05',
      '2026-05-06',
      '2026-05-07',
      '2026-05-08',
    ])
    expect(datesFor('rec-weekdays')).toEqual(['2026-05-04'])
    expect(datesFor('rec-range')).toEqual([
      '2026-05-03',
      '2026-05-04',
      '2026-05-05',
    ])
    expect(datesFor('rec-filter')).toEqual([
      '2026-05-04',
      '2026-05-06',
    ])
  })

  it('показывает переход через полночь у даты начала и ограничивает длинный период', () => {
    const schedule = makeSchedule({
      experiment: {
        start: '2026-05-01T20:00',
        end: '2026-05-06T12:00',
      },
      records: [
        {
          id: 'night',
          groupId: 'group-1',
          destinationPointId: 'point-room',
          interval: { start: '23:30', end: '01:00' },
          rule: { kind: 'date', date: '2026-05-01' },
        },
      ],
    })

    const preview = buildScheduleCalendarPreview(schedule)
    const tile = preview.days.find((day) => day.date === '2026-05-01')
    expect(tile?.occurrences[0]).toMatchObject({
      recordId: 'night',
      start: '23:30',
      end: '01:00',
      crossesMidnight: true,
    })
    expect(tile?.weekday).toBe(5)

    const truncated = buildScheduleCalendarPreview(schedule, { maxDays: 2 })
    expect(truncated.truncated).toBe(true)
    expect(truncated.totalDays).toBe(6)
    expect(truncated.days.some((day) => day.date === '2026-05-01')).toBe(true)
    expect(truncated.days.some((day) => day.date === '2026-05-02')).toBe(true)
    expect(truncated.days.some((day) => day.date === '2026-05-06')).toBe(false)
  })

  it('не падает на ошибке вычисления фильтра и некорректном периоде', () => {
    const schedule = makeSchedule({
      experiment: {
        start: '2026-05-01T08:00',
        end: '2026-05-02T08:00',
      },
      records: [
        {
          id: 'bad-filter',
          groupId: 'group-1',
          destinationPointId: 'point-room',
          interval: { start: '09:00', end: '10:00' },
          rule: { kind: 'filter', expression: 'true && 1' },
        },
      ],
    })
    const preview = buildScheduleCalendarPreview(schedule)
    expect(preview.days.every((day) => day.occurrences.length === 0)).toBe(true)

    const invalid = buildScheduleCalendarPreview({
      ...schedule,
      experiment: { start: '2026-05-02T08:00', end: '2026-05-01T08:00' },
    })
    expect(invalid.days).toEqual([])
    expect(invalid.totalDays).toBe(0)
  })
})
