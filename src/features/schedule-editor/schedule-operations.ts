import type { GroupEntity } from '@/models/group'
import type {
  ExperimentPeriod,
  RecurrenceRule,
  ScheduleEntity,
  ScheduleRecord,
} from '@/models/schedule'
import {
  formatLocalDateTime,
  isValidLocalDate,
  isValidLocalDateTime,
  isValidLocalTime,
  parseLocalDateTime,
  timeToMinutes,
} from '@/models/time'

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** Ищет группы по отображаемому имени без учёта регистра. Связь с расписанием всегда идёт по ID. */
export function filterGroupsByName(
  groups: readonly GroupEntity[],
  query: string,
): GroupEntity[] {
  const normalized = query.trim().toLocaleLowerCase('ru-RU')
  if (normalized.length === 0) return [...groups]
  return groups.filter((group) =>
    group.name.toLocaleLowerCase('ru-RU').includes(normalized),
  )
}

function cloneRule(rule: RecurrenceRule): RecurrenceRule {
  switch (rule.kind) {
    case 'weekdays':
      return { kind: 'weekdays', weekdays: [...rule.weekdays] }
    case 'date':
    case 'daily':
    case 'dateRange':
    case 'filter':
      return { ...rule }
  }
}

function copyScheduleName(name: string): string {
  const suffix = ' (копия)'
  if (name.length + suffix.length <= 200) return `${name}${suffix}`
  return `${name.slice(0, 200 - suffix.length).trimEnd()}${suffix}`
}

/**
 * Меняет карту целевого расписания и отвязывает все ссылки на точки.
 * Исходный объект не мутируется; записи и привязки групп сохраняются.
 */
export function changeScheduleMap(
  schedule: ScheduleEntity,
  mapId: string,
): ScheduleEntity {
  return {
    ...schedule,
    mapId,
    groupBindings: schedule.groupBindings.map((binding) => ({
      ...binding,
      startPointId: '',
    })),
    records: schedule.records.map((record) => ({
      ...record,
      destinationPointId: '',
      interval: { ...record.interval },
      rule: cloneRule(record.rule),
    })),
  }
}

/** Создаёт копию расписания с новым ID для другой карты, не меняя оригинал. */
export function createScheduleCopy(
  schedule: ScheduleEntity,
  newId: string,
  mapId: string,
): ScheduleEntity {
  return {
    ...changeScheduleMap(schedule, mapId),
    id: newId,
    name: copyScheduleName(schedule.name),
  }
}

export function addBindingForGroup(
  schedule: ScheduleEntity,
  groupId: string,
  count = 1,
): ScheduleEntity {
  if (groupId.trim().length === 0) return schedule
  if (schedule.groupBindings.some((binding) => binding.groupId === groupId)) {
    return schedule
  }
  const safeCount = Number.isInteger(count) && count >= 1 ? count : 1
  return {
    ...schedule,
    groupBindings: [
      ...schedule.groupBindings,
      { groupId, startPointId: '', count: safeCount },
    ],
  }
}

/** Отвязывает группу вместе с её записями, чтобы структура расписания оставалась согласованной. */
export function removeBinding(
  schedule: ScheduleEntity,
  groupId: string,
): ScheduleEntity {
  if (!schedule.groupBindings.some((binding) => binding.groupId === groupId)) {
    return schedule
  }
  return {
    ...schedule,
    groupBindings: schedule.groupBindings.filter(
      (binding) => binding.groupId !== groupId,
    ),
    records: schedule.records.filter((record) => record.groupId !== groupId),
  }
}

/** Исправляет ссылку на отсутствующую группу, перенося на неё привязку и записи. */
export function relinkGroup(
  schedule: ScheduleEntity,
  oldGroupId: string,
  newGroupId: string,
): ScheduleEntity {
  if (oldGroupId === newGroupId || newGroupId.trim().length === 0) return schedule
  if (!schedule.groupBindings.some((binding) => binding.groupId === oldGroupId)) {
    return schedule
  }
  if (schedule.groupBindings.some((binding) => binding.groupId === newGroupId)) {
    return schedule
  }
  return {
    ...schedule,
    groupBindings: schedule.groupBindings.map((binding) =>
      binding.groupId === oldGroupId
        ? { ...binding, groupId: newGroupId }
        : binding,
    ),
    records: schedule.records.map((record) =>
      record.groupId === oldGroupId
        ? { ...record, groupId: newGroupId }
        : record,
    ),
  }
}

export function setBindingStartPoint(
  schedule: ScheduleEntity,
  groupId: string,
  startPointId: string,
): ScheduleEntity {
  let changed = false
  const groupBindings = schedule.groupBindings.map((binding) => {
    if (binding.groupId !== groupId) return binding
    if (binding.startPointId === startPointId) return binding
    changed = true
    return { ...binding, startPointId }
  })
  return changed ? { ...schedule, groupBindings } : schedule
}

export function setBindingCount(
  schedule: ScheduleEntity,
  groupId: string,
  count: number,
): ScheduleEntity {
  if (!Number.isInteger(count) || count < 1) return schedule
  let changed = false
  const groupBindings = schedule.groupBindings.map((binding) => {
    if (binding.groupId !== groupId) return binding
    if (binding.count === count) return binding
    changed = true
    return { ...binding, count }
  })
  return changed ? { ...schedule, groupBindings } : schedule
}

export interface AddRecordOptions {
  groupId?: string
  destinationPointId?: string
  interval?: { start: string; end: string }
  rule?: RecurrenceRule
}

export function addRecord(
  schedule: ScheduleEntity,
  recordId: string,
  options: AddRecordOptions = {},
): ScheduleEntity {
  if (recordId.trim().length === 0) return schedule
  if (schedule.records.some((record) => record.id === recordId)) return schedule

  const groupId = options.groupId ?? schedule.groupBindings[0]?.groupId
  if (!groupId) return schedule
  if (!schedule.groupBindings.some((binding) => binding.groupId === groupId)) {
    return schedule
  }

  const startDate = isValidLocalDateTime(schedule.experiment.start)
    ? schedule.experiment.start.slice(0, 10)
    : null
  const defaultDate =
    startDate !== null && isValidLocalDate(startDate) ? startDate : null
  const rule: RecurrenceRule =
    options.rule ??
    (defaultDate !== null
      ? { kind: 'date', date: defaultDate }
      : { kind: 'daily' })

  const record: ScheduleRecord = {
    id: recordId,
    groupId,
    destinationPointId: options.destinationPointId ?? '',
    interval: options.interval
      ? { ...options.interval }
      : { start: '09:00', end: '10:00' },
    rule: cloneRule(rule),
  }
  return { ...schedule, records: [...schedule.records, record] }
}

export function updateRecord(
  schedule: ScheduleEntity,
  recordId: string,
  updater: (record: ScheduleRecord) => ScheduleRecord,
): ScheduleEntity {
  let changed = false
  const records = schedule.records.map((record) => {
    if (record.id !== recordId) return record
    const next = updater(record)
    const normalized = { ...next, id: record.id }
    changed = true
    return normalized
  })
  return changed ? { ...schedule, records } : schedule
}

export function setRecordDestinationPoint(
  schedule: ScheduleEntity,
  recordId: string,
  destinationPointId: string,
): ScheduleEntity {
  return updateRecord(schedule, recordId, (record) =>
    record.destinationPointId === destinationPointId
      ? record
      : { ...record, destinationPointId },
  )
}

export function setRecordInterval(
  schedule: ScheduleEntity,
  recordId: string,
  field: 'start' | 'end',
  value: string,
): ScheduleEntity {
  if (!isValidLocalTime(value)) return schedule
  return updateRecord(schedule, recordId, (record) =>
    record.interval[field] === value
      ? record
      : {
          ...record,
          interval: { ...record.interval, [field]: value },
        },
  )
}

export function setRecordRule(
  schedule: ScheduleEntity,
  recordId: string,
  rule: RecurrenceRule,
): ScheduleEntity {
  return updateRecord(schedule, recordId, (record) => ({
    ...record,
    rule: cloneRule(rule),
  }))
}

export function setRecordGroup(
  schedule: ScheduleEntity,
  recordId: string,
  groupId: string,
): ScheduleEntity {
  if (!schedule.groupBindings.some((binding) => binding.groupId === groupId)) {
    return schedule
  }
  return updateRecord(schedule, recordId, (record) =>
    record.groupId === groupId ? record : { ...record, groupId },
  )
}

export function removeRecord(
  schedule: ScheduleEntity,
  recordId: string,
): ScheduleEntity {
  const records = schedule.records.filter((record) => record.id !== recordId)
  return records.length === schedule.records.length
    ? schedule
    : { ...schedule, records }
}

/** Сдвигает локальное дата-время на целое число суток без учёта часового пояса. */
export function shiftLocalDateTimeDays(value: string, days: number): string {
  return formatLocalDateTime(parseLocalDateTime(value) + days * MS_PER_DAY)
}

/** Конец периода считается автоматически подставленным, если отстоит от начала ровно на сутки. */
export function isAutoExperimentPeriod(period: ExperimentPeriod): boolean {
  if (
    !isValidLocalDateTime(period.start) ||
    !isValidLocalDateTime(period.end)
  ) {
    return false
  }
  try {
    return period.end === shiftLocalDateTimeDays(period.start, 1)
  } catch {
    return false
  }
}

export function shiftAutoExperimentEnd(
  period: ExperimentPeriod,
  nextStart: string,
): string {
  if (isAutoExperimentPeriod(period) && isValidLocalDateTime(nextStart)) {
    return shiftLocalDateTimeDays(nextStart, 1)
  }
  return period.end
}

export type PeriodUpdateResult =
  | { ok: true; schedule: ScheduleEntity }
  | { ok: false; message: string }

export function applyExperimentPeriod(
  schedule: ScheduleEntity,
  start: string,
  end: string,
): PeriodUpdateResult {
  if (!isValidLocalDateTime(start) || !isValidLocalDateTime(end)) {
    return {
      ok: false,
      message: 'Ожидаются дата и время в формате ГГГГ-ММ-ДДTЧЧ:ММ',
    }
  }
  if (parseLocalDateTime(start) >= parseLocalDateTime(end)) {
    return { ok: false, message: 'Конец эксперимента должен быть позже начала' }
  }
  return {
    ok: true,
    schedule: { ...schedule, experiment: { start, end } },
  }
}

export function isCrossMidnightInterval(interval: {
  start: string
  end: string
}): boolean {
  if (!isValidLocalTime(interval.start) || !isValidLocalTime(interval.end)) {
    return false
  }
  return timeToMinutes(interval.end) < timeToMinutes(interval.start)
}
