import type { ExperimentPeriod, ScheduleEntity } from '@/models/schedule'
import {
  dateFromEpochDay,
  datePartOfLocalDateTime,
  epochDayFromDate,
  isValidLocalTime,
  timeToMinutes,
  tryParseLocalDateTime,
  weekdayFromEpochDay,
} from '@/models/time'
import { listRuleDatesInPeriod } from '@/models/validation'

export const DEFAULT_CALENDAR_PREVIEW_DAYS = 31

export interface ScheduleDayOccurrence {
  recordId: string
  groupId: string
  destinationPointId: string
  start: string
  end: string
  crossesMidnight: boolean
}

export interface ScheduleDayTile {
  date: string
  weekday: number
  occurrences: ScheduleDayOccurrence[]
}

export interface ScheduleCalendarPreview {
  days: ScheduleDayTile[]
  totalDays: number
  truncated: boolean
}

/**
 * Собирает плитки дней для отображения. Даты и применение правил вычисляются
 * существующей функцией движка listRuleDatesInPeriod, без дублирования календарной логики.
 * Для очень длинных периодов показывается ограниченное число первых дней.
 */
export function buildScheduleCalendarPreview(
  schedule: ScheduleEntity,
  options: { maxDays?: number } = {},
): ScheduleCalendarPreview {
  const period = schedule.experiment
  const periodStartMs = tryParseLocalDateTime(period.start)
  const periodEndMs = tryParseLocalDateTime(period.end)
  if (
    periodStartMs === null ||
    periodEndMs === null ||
    periodStartMs >= periodEndMs
  ) {
    return { days: [], totalDays: 0, truncated: false }
  }

  const startDay = epochDayFromDate(datePartOfLocalDateTime(period.start))
  const endDay = epochDayFromDate(datePartOfLocalDateTime(period.end))
  const totalDays = endDay - startDay + 1
  const maxDays = Math.max(
    1,
    Math.trunc(options.maxDays ?? DEFAULT_CALENDAR_PREVIEW_DAYS),
  )
  const truncated = totalDays > maxDays
  const previewEndDay = truncated ? startDay + maxDays - 1 : endDay
  const previewEnd = truncated
    ? `${dateFromEpochDay(previewEndDay + 1)}T00:00`
    : period.end
  const previewPeriod: ExperimentPeriod = { start: period.start, end: previewEnd }

  const occurrencesByDate = new Map<string, ScheduleDayOccurrence[]>()
  for (const record of schedule.records) {
    if (
      !isValidLocalTime(record.interval.start) ||
      !isValidLocalTime(record.interval.end)
    ) {
      continue
    }
    let dates: string[]
    try {
      dates = listRuleDatesInPeriod(schedule, record.id, previewPeriod)
    } catch {
      // Ошибку разбора/вычисления фильтра показывает контекстная диагностика.
      continue
    }
    const crossesMidnight =
      timeToMinutes(record.interval.end) < timeToMinutes(record.interval.start)
    for (const date of dates) {
      const list = occurrencesByDate.get(date) ?? []
      list.push({
        recordId: record.id,
        groupId: record.groupId,
        destinationPointId: record.destinationPointId,
        start: record.interval.start,
        end: record.interval.end,
        crossesMidnight,
      })
      occurrencesByDate.set(date, list)
    }
  }

  const dates = new Set<string>()
  for (let day = startDay; day <= previewEndDay; day += 1) {
    dates.add(dateFromEpochDay(day))
  }
  for (const date of occurrencesByDate.keys()) dates.add(date)

  const days: ScheduleDayTile[] = [...dates].sort().map((date) => ({
    date,
    weekday: weekdayFromEpochDay(epochDayFromDate(date)),
    occurrences: [...(occurrencesByDate.get(date) ?? [])].sort(
      (left, right) =>
        timeToMinutes(left.start) - timeToMinutes(right.start) ||
        left.recordId.localeCompare(right.recordId),
    ),
  }))

  return { days, totalDays, truncated }
}
