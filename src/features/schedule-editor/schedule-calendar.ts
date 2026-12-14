import type { ExperimentPeriod, ScheduleEntity } from '@/models/schedule'
import {
  dateFromEpochDay,
  datePartOfLocalDateTime,
  epochDayFromDate,
  isValidLocalDate,
  isValidLocalDateTime,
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
  page: number
  pageCount: number
  pageSize: number
  pageStartDate: string
  pageEndDate: string
}

export interface ScheduleCalendarPreviewOptions {
  maxDays?: number
  page?: number
}

/**
 * Для загруженного длинного расписания с конечными правилами открывает страницу
 * с самой ранней датой записи, чтобы первая страница не была пустой.
 */
export function suggestInitialCalendarPage(
  schedule: ScheduleEntity,
  pageSize: number = DEFAULT_CALENDAR_PREVIEW_DAYS,
): number {
  if (!isValidLocalDateTime(schedule.experiment.start)) return 0
  const safePageSize = Math.max(1, Math.trunc(pageSize))
  const periodStartDay = epochDayFromDate(
    datePartOfLocalDateTime(schedule.experiment.start),
  )
  let earliestDay: number | null = null
  for (const record of schedule.records) {
    let startDate: string
    if (record.rule.kind === 'date') {
      startDate = record.rule.date
    } else if (record.rule.kind === 'dateRange') {
      startDate = record.rule.startDate
    } else {
      return 0
    }
    if (!isValidLocalDate(startDate)) return 0
    const day = epochDayFromDate(startDate)
    if (earliestDay === null || day < earliestDay) earliestDay = day
  }
  if (earliestDay === null || earliestDay <= periodStartDay) return 0
  return Math.floor((earliestDay - periodStartDay) / safePageSize)
}

/**
 * Собирает плитки одного окна дней периода. Даты и применение правил вычисляются
 * существующей функцией движка listRuleDatesInPeriod, без дублирования календарной логики.
 * Для очень длинных периодов рендерится только выбранная страница, а не весь диапазон.
 */
export function buildScheduleCalendarPreview(
  schedule: ScheduleEntity,
  options: ScheduleCalendarPreviewOptions = {},
): ScheduleCalendarPreview {
  const period = schedule.experiment
  const periodStartMs = tryParseLocalDateTime(period.start)
  const periodEndMs = tryParseLocalDateTime(period.end)
  const maxDays = Math.max(
    1,
    Math.trunc(options.maxDays ?? DEFAULT_CALENDAR_PREVIEW_DAYS),
  )
  if (
    periodStartMs === null ||
    periodEndMs === null ||
    periodStartMs >= periodEndMs
  ) {
    return {
      days: [],
      totalDays: 0,
      truncated: false,
      page: 0,
      pageCount: 1,
      pageSize: maxDays,
      pageStartDate: '',
      pageEndDate: '',
    }
  }

  const startDay = epochDayFromDate(datePartOfLocalDateTime(period.start))
  const endDay = epochDayFromDate(datePartOfLocalDateTime(period.end))
  const totalDays = endDay - startDay + 1
  const pageCount = Math.max(1, Math.ceil(totalDays / maxDays))
  const requestedPage = Math.trunc(options.page ?? 0)
  const page = Math.min(pageCount - 1, Math.max(0, requestedPage))
  const pageStartDay = startDay + page * maxDays
  const pageEndDay = Math.min(endDay, pageStartDay + maxDays - 1)
  const pageStartDate = dateFromEpochDay(pageStartDay)
  const pageEndDate = dateFromEpochDay(pageEndDay)
  const truncated = pageCount > 1
  const previewStart =
    page === 0 ? period.start : `${pageStartDate}T00:00`
  const previewEnd =
    pageEndDay === endDay
      ? period.end
      : `${dateFromEpochDay(pageEndDay + 1)}T00:00`
  const previewPeriod: ExperimentPeriod = { start: previewStart, end: previewEnd }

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
  for (let day = pageStartDay; day <= pageEndDay; day += 1) {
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

  return {
    days,
    totalDays,
    truncated,
    page,
    pageCount,
    pageSize: maxDays,
    pageStartDate,
    pageEndDate,
  }
}
