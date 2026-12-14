import type { ScheduleEntity, ScheduleRecord } from '@/models/schedule'
import {
  dateFromEpochDay,
  epochDayFromDate,
  isValidLocalDate,
  isValidLocalDateTime,
  isValidLocalTime,
  parseLocalDateTime,
  timeToMinutes,
} from '@/models/time'

const MAX_EPOCH_DAY = epochDayFromDate('9999-12-31')

export type SchedulePeriodSuggestionReason =
  | 'empty'
  | 'open-rules'
  | 'invalid'
  | 'out-of-calendar'

export type SchedulePeriodSuggestion =
  | { ok: true; start: string; end: string }
  | { ok: false; reason: SchedulePeriodSuggestionReason; message: string }

function recordDateRange(
  record: ScheduleRecord,
): { startDate: string; endDate: string } | null {
  switch (record.rule.kind) {
    case 'date':
      return { startDate: record.rule.date, endDate: record.rule.date }
    case 'dateRange':
      return {
        startDate: record.rule.startDate,
        endDate: record.rule.endDate,
      }
    case 'daily':
    case 'weekdays':
    case 'filter':
      return null
  }
}

/**
 * Предлагает период эксперимента по фактическим записям расписания.
 * Диапазон выводится только для непустого набора записей, все правила которых
 * конечны: date или dateRange. Берится самое раннее начало и самое позднее
 * окончание по всем записям; переход через полночь сдвигает окончание на сутки.
 */
export function deriveSchedulePeriodFromRecords(
  schedule: ScheduleEntity,
): SchedulePeriodSuggestion {
  if (schedule.records.length === 0) {
    return {
      ok: false,
      reason: 'empty',
      message: 'В расписании нет записей — оставлен текущий диапазон',
    }
  }

  const finiteRecords: Array<{
    record: ScheduleRecord
    startDate: string
    endDate: string
  }> = []

  for (const record of schedule.records) {
    const range = recordDateRange(record)
    if (range === null) {
      return {
        ok: false,
        reason: 'open-rules',
        message:
          'В расписании есть открытые правила (ежедневно, дни недели или фильтр) — оставлен текущий диапазон',
      }
    }
    if (
      !isValidLocalDate(range.startDate) ||
      !isValidLocalDate(range.endDate)
    ) {
      return {
        ok: false,
        reason: 'invalid',
        message: 'В записи указана некорректная дата — оставлен текущий диапазон',
      }
    }
    if (epochDayFromDate(range.startDate) > epochDayFromDate(range.endDate)) {
      return {
        ok: false,
        reason: 'invalid',
        message:
          'Конец диапазона дат раньше начала — оставлен текущий диапазон',
      }
    }
    if (
      !isValidLocalTime(record.interval.start) ||
      !isValidLocalTime(record.interval.end)
    ) {
      return {
        ok: false,
        reason: 'invalid',
        message: 'В записи указано некорректное время — оставлен текущий диапазон',
      }
    }
    const startMinutes = timeToMinutes(record.interval.start)
    const endMinutes = timeToMinutes(record.interval.end)
    if (startMinutes === endMinutes) {
      return {
        ok: false,
        reason: 'invalid',
        message:
          'Начало и конец интервала совпадают — оставлен текущий диапазон',
      }
    }
    finiteRecords.push({
      record,
      startDate: range.startDate,
      endDate: range.endDate,
    })
  }

  let earliestStart: string | null = null
  let latestEnd: string | null = null

  for (const { record, startDate, endDate } of finiteRecords) {
    const start = `${startDate}T${record.interval.start}`
    if (!isValidLocalDateTime(start)) {
      return {
        ok: false,
        reason: 'invalid',
        message: 'Начало записи вне допустимого формата — оставлен текущий диапазон',
      }
    }

    const crossesMidnight =
      timeToMinutes(record.interval.end) <
      timeToMinutes(record.interval.start)
    const endEpochDay =
      epochDayFromDate(endDate) + (crossesMidnight ? 1 : 0)
    if (endEpochDay > MAX_EPOCH_DAY) {
      return {
        ok: false,
        reason: 'out-of-calendar',
        message:
          'Переход через полночь последнего дня выходит за границы календаря 0000–9999 — оставлен текущий диапазон',
      }
    }
    const end = `${dateFromEpochDay(endEpochDay)}T${record.interval.end}`
    if (!isValidLocalDateTime(end)) {
      return {
        ok: false,
        reason: 'out-of-calendar',
        message:
          'Окончание записи выходит за границы календаря 0000–9999 — оставлен текущий диапазон',
      }
    }
    if (parseLocalDateTime(end) <= parseLocalDateTime(start)) {
      return {
        ok: false,
        reason: 'out-of-calendar',
        message:
          'Интервал записи не помещается в границы календаря 0000–9999 — оставлен текущий диапазон',
      }
    }

    if (
      earliestStart === null ||
      parseLocalDateTime(start) < parseLocalDateTime(earliestStart)
    ) {
      earliestStart = start
    }
    if (
      latestEnd === null ||
      parseLocalDateTime(end) > parseLocalDateTime(latestEnd)
    ) {
      latestEnd = end
    }
  }

  if (earliestStart === null || latestEnd === null) {
    return {
      ok: false,
      reason: 'empty',
      message: 'В расписании нет записей — оставлен текущий диапазон',
    }
  }

  if (parseLocalDateTime(earliestStart) >= parseLocalDateTime(latestEnd)) {
    return {
      ok: false,
      reason: 'invalid',
      message: 'Не удалось получить корректный период — оставлен текущий диапазон',
    }
  }

  return { ok: true, start: earliestStart, end: latestEnd }
}
