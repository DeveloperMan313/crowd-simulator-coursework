import type { GroupEntity } from './group'
import type { MapEntity } from './map'
import type { Diagnostic } from './diagnostics'
import { isReadyForSimulation } from './diagnostics'
import type { ExperimentPeriod, RecurrenceRule, ScheduleEntity } from './schedule'
import { evaluateFilterExpression, type FilterContext } from './filter'
import {
  dateFromEpochDay,
  datePartOfLocalDateTime,
  dateTimeAtMinutes,
  epochDayFromDate,
  formatLocalDateTime,
  parseLocalDateTime,
  timeToMinutes,
  weekdayFromDate,
} from './time'

const MS_PER_DAY = 24 * 60 * 60 * 1000
const MAX_SCHEDULE_DAYS = 36600

export interface ScheduleValidationContext {
  map: MapEntity | null | undefined
  groups: readonly GroupEntity[]
}

export interface ExperimentValidationContext {
  map: MapEntity | null | undefined
  schedule: ScheduleEntity
  groups: readonly GroupEntity[]
  period?: ExperimentPeriod
}

export interface DatasetValidationInput {
  maps: readonly MapEntity[]
  groups: readonly GroupEntity[]
  schedules: readonly ScheduleEntity[]
}

export interface ScheduleOccurrence {
  recordId: string
  groupId: string
  destinationPointId: string
  ruleDate: string
  startMs: number
  endMs: number
}

export function validateMapContext(map: MapEntity): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const minX = map.bounds.x
  const minY = map.bounds.y
  const maxX = map.bounds.x + map.bounds.width
  const maxY = map.bounds.y + map.bounds.height

  map.points.forEach((point, index) => {
    const { x, y } = point.position
    if (x < minX || x > maxX || y < minY || y > maxY) {
      diagnostics.push({
        code: 'POINT_OUTSIDE_BOUNDS',
        severity: 'error',
        message: `Точка «${point.name}» (${point.id}) находится вне границ карты`,
        entityKind: 'map',
        entityId: map.id,
        field: `points.${index}.position`,
        referenceId: point.id,
      })
    }
  })

  return diagnostics
}

export function validateGroupMembership(groups: readonly GroupEntity[]): Diagnostic[] {
  const agentGroups = new Map<string, string[]>()

  for (const group of groups) {
    for (const agent of group.members) {
      const existing = agentGroups.get(agent.id)
      if (existing) {
        existing.push(group.id)
      } else {
        agentGroups.set(agent.id, [group.id])
      }
    }
  }

  const diagnostics: Diagnostic[] = []
  for (const [agentId, groupIds] of agentGroups) {
    if (groupIds.length > 1) {
      diagnostics.push({
        code: 'DUPLICATE_AGENT_ID',
        severity: 'error',
        message: `Агент ${agentId} принадлежит нескольким группам: ${groupIds.join(', ')}`,
        entityKind: 'group',
        entityId: groupIds[0],
        referenceId: agentId,
        details: { groupIds },
      })
    }
  }

  return diagnostics
}

function dateToFilterContext(date: string): FilterContext {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  return {
    year,
    month,
    day,
    weekday: weekdayFromDate(date),
  }
}

function ruleMatchesDate(rule: RecurrenceRule, date: string): boolean {
  switch (rule.kind) {
    case 'date':
      return rule.date === date
    case 'daily':
      return true
    case 'weekdays':
      return rule.weekdays.includes(weekdayFromDate(date))
    case 'dateRange':
      return date >= rule.startDate && date <= rule.endDate
    case 'filter':
      return evaluateFilterExpression(rule.expression, dateToFilterContext(date))
  }
}

interface ExpandedOccurrences {
  occurrences: ScheduleOccurrence[]
  diagnostics: Diagnostic[]
}

function expandOccurrences(
  schedule: ScheduleEntity,
  period: ExperimentPeriod,
  periodStartMs: number,
  periodEndMs: number,
): ExpandedOccurrences {
  const occurrences: ScheduleOccurrence[] = []
  const diagnostics: Diagnostic[] = []

  const startDay = epochDayFromDate(datePartOfLocalDateTime(period.start))
  const endDay = epochDayFromDate(datePartOfLocalDateTime(period.end))
  const firstDay = startDay - 1
  const dayCount = endDay - firstDay + 1

  if (dayCount > MAX_SCHEDULE_DAYS) {
    diagnostics.push({
      code: 'PERIOD_TOO_LONG',
      severity: 'error',
      message: `Период расписания превышает допустимые ${MAX_SCHEDULE_DAYS} дней`,
      entityKind: 'schedule',
      entityId: schedule.id,
      field: 'experiment',
    })
    return { occurrences, diagnostics }
  }

  for (const record of schedule.records) {
    const startMinutes = timeToMinutes(record.interval.start)
    const endMinutes = timeToMinutes(record.interval.end)
    const crossesMidnight = endMinutes < startMinutes

    let filterFailureReported = false

    for (let offset = 0; offset < dayCount; offset += 1) {
      const date = dateFromEpochDay(firstDay + offset)
      if (record.rule.kind === 'date' && record.rule.date !== date) continue

      let matches: boolean
      try {
        matches = ruleMatchesDate(record.rule, date)
      } catch (error) {
        if (!filterFailureReported) {
          diagnostics.push({
            code: 'FILTER_EVALUATION_ERROR',
            severity: 'error',
            message: `Ошибка вычисления фильтра записи ${record.id}: ${
              error instanceof Error ? error.message : 'неизвестная ошибка'
            }`,
            entityKind: 'schedule',
            entityId: schedule.id,
            field: `records.${record.id}.rule`,
            referenceId: record.id,
          })
          filterFailureReported = true
        }
        continue
      }

      if (!matches) continue

      const startMs = dateTimeAtMinutes(date, startMinutes)
      const endMs = dateTimeAtMinutes(date, endMinutes) + (crossesMidnight ? MS_PER_DAY : 0)

      if (startMs < periodEndMs && endMs > periodStartMs) {
        occurrences.push({
          recordId: record.id,
          groupId: record.groupId,
          destinationPointId: record.destinationPointId,
          ruleDate: date,
          startMs,
          endMs,
        })
      }
    }
  }

  return { occurrences, diagnostics }
}

export function findScheduleConflicts(
  schedule: ScheduleEntity,
  period: ExperimentPeriod = schedule.experiment,
): Diagnostic[] {
  const periodStartMs = parseLocalDateTime(period.start)
  const periodEndMs = parseLocalDateTime(period.end)
  if (periodStartMs >= periodEndMs) return []

  const expanded = expandOccurrences(schedule, period, periodStartMs, periodEndMs)
  const diagnostics = [...expanded.diagnostics]

  const byGroup = new Map<string, ScheduleOccurrence[]>()
  for (const occurrence of expanded.occurrences) {
    const list = byGroup.get(occurrence.groupId)
    if (list) list.push(occurrence)
    else byGroup.set(occurrence.groupId, [occurrence])
  }

  for (const [groupId, groupOccurrences] of byGroup) {
    const sorted = [...groupOccurrences].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)

    for (let i = 0; i < sorted.length; i += 1) {
      const first = sorted[i]!
      for (let j = i + 1; j < sorted.length; j += 1) {
        const second = sorted[j]!
        if (second.startMs >= first.endMs) break
        if (first.recordId === second.recordId) continue

        const overlapStart = Math.max(first.startMs, second.startMs)
        const overlapEnd = Math.min(first.endMs, second.endMs)

        if (overlapStart < overlapEnd && overlapStart < periodEndMs && overlapEnd > periodStartMs) {
          diagnostics.push({
            code: 'INTERVAL_CONFLICT',
            severity: 'error',
            message: `Пересечение интервалов группы ${groupId}: записи ${first.recordId} и ${second.recordId} с ${formatLocalDateTime(overlapStart)} по ${formatLocalDateTime(overlapEnd)}`,
            entityKind: 'schedule',
            entityId: schedule.id,
            field: 'records',
            referenceId: groupId,
            details: {
              groupId,
              recordIds: [first.recordId, second.recordId],
              overlapStart: formatLocalDateTime(overlapStart),
              overlapEnd: formatLocalDateTime(overlapEnd),
            },
          })
        }
      }
    }
  }

  return diagnostics
}

export function validateScheduleContext(
  schedule: ScheduleEntity,
  context: ScheduleValidationContext,
  options: { period?: ExperimentPeriod } = {},
): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const period = options.period ?? schedule.experiment

  const periodValid =
    (() => {
      try {
        return parseLocalDateTime(period.start) < parseLocalDateTime(period.end)
      } catch {
        return false
      }
    })()

  if (!periodValid) {
    diagnostics.push({
      code: 'PERIOD_INVALID',
      severity: 'error',
      message: 'Период запуска имеет некорректные границы или конец раньше начала',
      entityKind: 'schedule',
      entityId: schedule.id,
      field: 'experiment',
    })
  }

  const map =
    context.map && context.map.id === schedule.mapId
      ? context.map
      : null

  if (!map) {
    diagnostics.push({
      code: 'MISSING_MAP',
      severity: 'error',
      message: `В локальной базе отсутствует карта ${schedule.mapId}, на которую ссылается расписание`,
      entityKind: 'schedule',
      entityId: schedule.id,
      field: 'mapId',
      referenceId: schedule.mapId,
    })
  }

  const mapPointIds = map ? new Set(map.points.map((point) => point.id)) : null
  if (map && mapPointIds) {
    schedule.groupBindings.forEach((binding, index) => {
      if (!mapPointIds.has(binding.startPointId)) {
        diagnostics.push({
          code: 'MISSING_START_POINT',
          severity: 'error',
          message: `Стартовая точка ${binding.startPointId} группы ${binding.groupId} отсутствует на карте ${map.id}`,
          entityKind: 'schedule',
          entityId: schedule.id,
          field: `groupBindings.${index}.startPointId`,
          referenceId: binding.startPointId,
          details: { groupId: binding.groupId },
        })
      }
    })

    schedule.records.forEach((record, index) => {
      if (!mapPointIds.has(record.destinationPointId)) {
        diagnostics.push({
          code: 'MISSING_DESTINATION_POINT',
          severity: 'error',
          message: `Точка назначения ${record.destinationPointId} записи ${record.id} отсутствует на карте ${map.id}`,
          entityKind: 'schedule',
          entityId: schedule.id,
          field: `records.${index}.destinationPointId`,
          referenceId: record.destinationPointId,
          details: { recordId: record.id, groupId: record.groupId },
        })
      }
    })
  }

  const groupsById = new Map(context.groups.map((group) => [group.id, group]))
  const bindingGroupIds = new Set(schedule.groupBindings.map((binding) => binding.groupId))

  schedule.groupBindings.forEach((binding, index) => {
    const group = groupsById.get(binding.groupId)
    if (!group) {
      diagnostics.push({
        code: 'MISSING_GROUP',
        severity: 'error',
        message: `В локальной базе отсутствует группа ${binding.groupId}, на которую ссылается расписание`,
        entityKind: 'schedule',
        entityId: schedule.id,
        field: `groupBindings.${index}.groupId`,
        referenceId: binding.groupId,
      })
      return
    }

    if (binding.count > group.members.length) {
      diagnostics.push({
        code: 'GROUP_COUNT_EXCEEDS_MEMBERS',
        severity: 'error',
        message: `Группе ${group.id} требуется ${binding.count} активных участников, а в группе только ${group.members.length}`,
        entityKind: 'schedule',
        entityId: schedule.id,
        field: `groupBindings.${index}.count`,
        referenceId: group.id,
        details: { count: binding.count, available: group.members.length },
      })
    }
  })

  schedule.records.forEach((record, index) => {
    if (!bindingGroupIds.has(record.groupId)) {
      diagnostics.push({
        code: 'GROUP_BINDING_NOT_FOUND',
        severity: 'error',
        message: `Запись ${record.id} ссылается на группу ${record.groupId} без привязки в расписании`,
        entityKind: 'schedule',
        entityId: schedule.id,
        field: `records.${index}.groupId`,
        referenceId: record.groupId,
      })
    }
  })

  if (periodValid) {
    diagnostics.push(...findScheduleConflicts(schedule, period))
  }

  return diagnostics
}

export function validateDataset(input: DatasetValidationInput): Diagnostic[] {
  const diagnostics: Diagnostic[] = []

  for (const map of input.maps) {
    diagnostics.push(...validateMapContext(map))
  }
  diagnostics.push(...validateGroupMembership(input.groups))

  const mapsById = new Map(input.maps.map((map) => [map.id, map]))
  for (const schedule of input.schedules) {
    diagnostics.push(
      ...validateScheduleContext(schedule, {
        map: mapsById.get(schedule.mapId),
        groups: input.groups,
      }),
    )
  }

  return diagnostics
}

export function validateExperimentContext(
  context: ExperimentValidationContext,
): { ready: boolean; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = []

  if (context.map) {
    diagnostics.push(...validateMapContext(context.map))
  }
  diagnostics.push(...validateGroupMembership(context.groups))
  diagnostics.push(
    ...validateScheduleContext(
      context.schedule,
      { map: context.map, groups: context.groups },
      { period: context.period },
    ),
  )

  return {
    ready: isReadyForSimulation(diagnostics),
    diagnostics,
  }
}

/** Возвращает даты, на которые правило даёт интервал, пересекающий указанный период. */
export function listRuleDatesInPeriod(
  schedule: ScheduleEntity,
  recordId: string,
  period: ExperimentPeriod = schedule.experiment,
): string[] {
  const record = schedule.records.find((item) => item.id === recordId)
  if (!record) return []
  const periodStartMs = parseLocalDateTime(period.start)
  const periodEndMs = parseLocalDateTime(period.end)
  const startDay = epochDayFromDate(datePartOfLocalDateTime(period.start))
  const endDay = epochDayFromDate(datePartOfLocalDateTime(period.end))
  const startMinutes = timeToMinutes(record.interval.start)
  const endMinutes = timeToMinutes(record.interval.end)
  const crossesMidnight = endMinutes < startMinutes
  const dates: string[] = []
  for (let day = startDay - 1; day <= endDay; day += 1) {
    const date = dateFromEpochDay(day)
    if (!ruleMatchesDate(record.rule, date)) continue
    const startMs = dateTimeAtMinutes(date, startMinutes)
    const endMs = dateTimeAtMinutes(date, endMinutes) + (crossesMidnight ? MS_PER_DAY : 0)
    if (startMs < periodEndMs && endMs > periodStartMs) {
      dates.push(date)
    }
  }
  return dates
}
