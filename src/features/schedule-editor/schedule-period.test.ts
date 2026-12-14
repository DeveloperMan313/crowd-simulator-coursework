import { describe, expect, it } from 'vitest'
import type { RecurrenceRule } from '@/models/schedule'
import { makeSchedule } from '@/test/fixtures'
import { deriveSchedulePeriodFromRecords } from './schedule-period'

function withRecords(
  records: Array<{
    id: string
    groupId?: string
    destinationPointId?: string
    interval: { start: string; end: string }
    rule: RecurrenceRule
  }>,
) {
  const base = makeSchedule({ records: [] })
  return {
    ...base,
    records: records.map((record) => ({
      id: record.id,
      groupId: record.groupId ?? 'group-1',
      destinationPointId: record.destinationPointId ?? 'point-room',
      interval: record.interval,
      rule: record.rule,
    })),
  }
}

describe('период по фактическим записям расписания', () => {
  it('выводит диапазон для одной даты и диапазона с переходом через полночь', () => {
    const single = deriveSchedulePeriodFromRecords(
      withRecords([
        {
          id: 'r1',
          interval: { start: '09:00', end: '10:30' },
          rule: { kind: 'date', date: '2026-05-01' },
        },
      ]),
    )
    expect(single).toEqual({
      ok: true,
      start: '2026-05-01T09:00',
      end: '2026-05-01T10:30',
    })

    const overnightLastDay = deriveSchedulePeriodFromRecords(
      withRecords([
        {
          id: 'night',
          interval: { start: '23:30', end: '01:00' },
          rule: {
            kind: 'dateRange',
            startDate: '2026-05-01',
            endDate: '2026-05-03',
          },
        },
      ]),
    )
    expect(overnightLastDay).toEqual({
      ok: true,
      start: '2026-05-01T23:30',
      end: '2026-05-04T01:00',
    })
  })

  it('берёт самое раннее начало и самое позднее окончание по всем группам', () => {
    const result = deriveSchedulePeriodFromRecords(
      withRecords([
        {
          id: 'later-start',
          groupId: 'group-2',
          interval: { start: '09:00', end: '10:00' },
          rule: { kind: 'date', date: '2026-05-05' },
        },
        {
          id: 'earliest-start',
          groupId: 'group-1',
          interval: { start: '23:30', end: '01:00' },
          rule: {
            kind: 'dateRange',
            startDate: '2026-05-01',
            endDate: '2026-05-03',
          },
        },
        {
          id: 'latest-end',
          groupId: 'group-2',
          interval: { start: '12:00', end: '13:00' },
          rule: { kind: 'date', date: '2026-05-06' },
        },
      ]),
    )
    expect(result).toEqual({
      ok: true,
      start: '2026-05-01T23:30',
      end: '2026-05-06T13:00',
    })

    const byEndDateTime = deriveSchedulePeriodFromRecords(
      withRecords([
        {
          id: 'overnight',
          interval: { start: '23:30', end: '01:00' },
          rule: {
            kind: 'dateRange',
            startDate: '2026-05-01',
            endDate: '2026-05-03',
          },
        },
        {
          id: 'same-day-later',
          interval: { start: '00:30', end: '00:40' },
          rule: { kind: 'date', date: '2026-05-04' },
        },
      ]),
    )
    expect(byEndDateTime).toEqual({
      ok: true,
      start: '2026-05-01T23:30',
      end: '2026-05-04T01:00',
    })
  })

  it('не выводит диапазон для пустого набора и открытых правил', () => {
    const empty = deriveSchedulePeriodFromRecords(withRecords([]))
    expect(empty).toMatchObject({ ok: false, reason: 'empty' })

    const openRules: RecurrenceRule[] = [
      { kind: 'daily' },
      { kind: 'weekdays', weekdays: [1, 5] },
      { kind: 'filter', expression: 'weekday <= 5' },
    ]
    for (const rule of openRules) {
      const result = deriveSchedulePeriodFromRecords(
        withRecords([
          {
            id: 'finite',
            interval: { start: '09:00', end: '10:00' },
            rule: { kind: 'date', date: '2026-05-01' },
          },
          {
            id: 'open',
            interval: { start: '09:00', end: '10:00' },
            rule,
          },
        ]),
      )
      expect(result).toMatchObject({ ok: false, reason: 'open-rules' })
    }
  })

  it('проверяет границы календаря 0000–9999', () => {
    expect(
      deriveSchedulePeriodFromRecords(
        withRecords([
          {
            id: 'min',
            interval: { start: '00:00', end: '23:59' },
            rule: { kind: 'date', date: '0000-01-01' },
          },
        ]),
      ),
    ).toEqual({
      ok: true,
      start: '0000-01-01T00:00',
      end: '0000-01-01T23:59',
    })

    expect(
      deriveSchedulePeriodFromRecords(
        withRecords([
          {
            id: 'max',
            interval: { start: '09:00', end: '10:00' },
            rule: { kind: 'date', date: '9999-12-31' },
          },
        ]),
      ),
    ).toEqual({
      ok: true,
      start: '9999-12-31T09:00',
      end: '9999-12-31T10:00',
    })

    expect(
      deriveSchedulePeriodFromRecords(
        withRecords([
          {
            id: 'overflow',
            interval: { start: '23:30', end: '01:00' },
            rule: { kind: 'date', date: '9999-12-31' },
          },
        ]),
      ),
    ).toMatchObject({ ok: false, reason: 'out-of-calendar' })

    expect(
      deriveSchedulePeriodFromRecords(
        withRecords([
          {
            id: 'overflow-equal',
            interval: { start: '23:59', end: '00:00' },
            rule: { kind: 'date', date: '9999-12-31' },
          },
        ]),
      ),
    ).toMatchObject({ ok: false, reason: 'out-of-calendar' })
  })

  it('отклоняет некорректные интервалы и обратный диапазон дат', () => {
    expect(
      deriveSchedulePeriodFromRecords(
        withRecords([
          {
            id: 'equal',
            interval: { start: '09:00', end: '09:00' },
            rule: { kind: 'date', date: '2026-05-01' },
          },
        ]),
      ),
    ).toMatchObject({ ok: false, reason: 'invalid' })

    expect(
      deriveSchedulePeriodFromRecords(
        withRecords([
          {
            id: 'bad-range',
            interval: { start: '09:00', end: '10:00' },
            rule: {
              kind: 'dateRange',
              startDate: '2026-05-03',
              endDate: '2026-05-01',
            },
          },
        ]),
      ),
    ).toMatchObject({ ok: false, reason: 'invalid' })
  })
})
