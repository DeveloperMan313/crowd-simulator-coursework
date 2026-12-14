import type { MapEntity } from '@/models/map'
import type {
  RecurrenceRule,
  ScheduleEntity,
  ScheduleRecord,
} from '@/models/schedule'

const WEEKDAY_NAMES: Readonly<Record<number, string>> = {
  1: 'Пн',
  2: 'Вт',
  3: 'Ср',
  4: 'Чт',
  5: 'Пт',
  6: 'Сб',
  7: 'Вс',
}

export function findScheduleRecord(
  schedule: ScheduleEntity | null | undefined,
  recordId: string | null | undefined,
): ScheduleRecord | null {
  if (!schedule || !recordId) return null
  return schedule.records.find((record) => record.id === recordId) ?? null
}

export function describeScheduleRule(rule: RecurrenceRule): string {
  switch (rule.kind) {
    case 'date':
      return `дата ${rule.date}`
    case 'daily':
      return 'ежедневно'
    case 'weekdays':
      return `дни недели: ${rule.weekdays
        .map((weekday) => WEEKDAY_NAMES[weekday] ?? String(weekday))
        .join(', ')}`
    case 'dateRange':
      return `${rule.startDate} — ${rule.endDate}`
    case 'filter':
      return `фильтр: ${rule.expression}`
  }
}

export function getPointName(
  map: MapEntity | null | undefined,
  pointId: string | null | undefined,
): string | null {
  if (!map || !pointId) return null
  return map.points.find((point) => point.id === pointId)?.name ?? null
}

export function formatPointLabel(
  map: MapEntity | null | undefined,
  pointId: string | null | undefined,
): string {
  if (!pointId) return '—'
  const name = getPointName(map, pointId)
  return name ? `${name} (${pointId})` : pointId
}
