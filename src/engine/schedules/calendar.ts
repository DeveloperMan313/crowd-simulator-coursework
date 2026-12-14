import { evaluateFilterExpression, type FilterContext } from '@/models/filter'
import type { ExperimentPeriod, RecurrenceRule, ScheduleEntity } from '@/models/schedule'
import type { ScheduleOccurrence } from '@/models/validation'
import {
  dateFromEpochDay,
  datePartOfLocalDateTime,
  epochDayFromDate,
  localDatePartsFromEpochDay,
  timeToMinutes,
  tryParseLocalDateTime,
  weekdayFromEpochDay,
} from '@/models/time'

const MS_PER_DAY = 24 * 60 * 60 * 1000

function filterContextForEpochDay(epochDay: number): FilterContext {
  const { year, month, day } = localDatePartsFromEpochDay(epochDay)
  return {
    year,
    month,
    day,
    weekday: weekdayFromEpochDay(epochDay),
  }
}

function ruleMatchesEpochDay(
  rule: RecurrenceRule,
  epochDay: number,
): boolean {
  switch (rule.kind) {
    case 'date':
      return epochDayFromDate(rule.date) === epochDay
    case 'daily':
      return true
    case 'weekdays':
      return rule.weekdays.includes(weekdayFromEpochDay(epochDay))
    case 'dateRange':
      return (
        epochDay >= epochDayFromDate(rule.startDate) &&
        epochDay <= epochDayFromDate(rule.endDate)
      )
    case 'filter':
      return evaluateFilterExpression(
        rule.expression,
        filterContextForEpochDay(epochDay),
      )
  }
}

/** Проверяет правило повторения для календарной даты начала записи. */
export function ruleMatchesDate(rule: RecurrenceRule, date: string): boolean {
  return ruleMatchesEpochDay(rule, epochDayFromDate(date))
}

/**
 * Разворачивает конкретные записи расписания в локальные интервалы
 * `[startMs, endMs)` без часового пояса. Учитывает ночные записи через
 * полночь по дате начала и правило, применённое к дате начала. В выборку
 * попадают только интервалы, пересекающие период. Порядок детерминирован:
 * начало, конец, затем ID записи.
 */
export function expandScheduleOccurrences(
  schedule: ScheduleEntity,
  period: ExperimentPeriod = schedule.experiment,
): ScheduleOccurrence[] {
  const periodStartMs = tryParseLocalDateTime(period.start)
  const periodEndMs = tryParseLocalDateTime(period.end)
  if (
    periodStartMs === null ||
    periodEndMs === null ||
    periodStartMs >= periodEndMs
  ) {
    return []
  }

  const startDay = epochDayFromDate(datePartOfLocalDateTime(period.start))
  const endDay = epochDayFromDate(datePartOfLocalDateTime(period.end))
  const occurrences: ScheduleOccurrence[] = []

  for (const record of schedule.records) {
    const startMinutes = timeToMinutes(record.interval.start)
    const endMinutes = timeToMinutes(record.interval.end)
    const crossesMidnight = endMinutes < startMinutes
    for (
      let epochDay = startDay - 1;
      epochDay <= endDay;
      epochDay += 1
    ) {
      const startMs =
        epochDay * MS_PER_DAY + startMinutes * 60 * 1000
      const endMs =
        epochDay * MS_PER_DAY +
        endMinutes * 60 * 1000 +
        (crossesMidnight ? MS_PER_DAY : 0)
      if (!(startMs < periodEndMs && endMs > periodStartMs)) continue
      if (!ruleMatchesEpochDay(record.rule, epochDay)) continue
      occurrences.push({
        recordId: record.id,
        groupId: record.groupId,
        destinationPointId: record.destinationPointId,
        ruleDate: dateFromEpochDay(epochDay),
        startMs,
        endMs,
      })
    }
  }

  occurrences.sort(
    (left, right) =>
      left.startMs - right.startMs ||
      left.endMs - right.endMs ||
      (left.recordId < right.recordId
        ? -1
        : left.recordId > right.recordId
          ? 1
          : 0),
  )
  return occurrences
}

/** Группирует интервалы по группе, сохраняя детерминированный порядок внутри. */
export function groupOccurrencesByGroup(
  occurrences: readonly ScheduleOccurrence[],
): Map<string, ScheduleOccurrence[]> {
  const result = new Map<string, ScheduleOccurrence[]>()
  for (const occurrence of occurrences) {
    const list = result.get(occurrence.groupId)
    if (list) list.push(occurrence)
    else result.set(occurrence.groupId, [occurrence])
  }
  for (const list of result.values()) {
    list.sort(
      (left, right) =>
        left.startMs - right.startMs ||
        left.endMs - right.endMs ||
        (left.recordId < right.recordId
          ? -1
          : left.recordId > right.recordId
            ? 1
            : 0),
    )
  }
  return result
}
