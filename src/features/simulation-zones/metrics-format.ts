import type { ZoneAnalyticsSummary } from '@/engine/analytics'

function formatNumber(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '—'
}

export function formatDensity(value: number): string {
  return `${formatNumber(value, 3)} чел/м²`
}

export function formatSpeed(value: number): string {
  return `${formatNumber(value, 2)} м/с`
}

export function formatDuration(value: number): string {
  return `${formatNumber(value, 2)} с`
}

export function formatCompletedDurations(
  durations: readonly number[],
  limit = 6,
): string {
  if (durations.length === 0) return '—'
  const shown = durations.slice(0, limit).map((duration) => formatDuration(duration))
  const rest = durations.length - shown.length
  return rest > 0 ? `${shown.join(', ')} и ещё ${rest}` : shown.join(', ')
}

export function formatZoneMetricsSummary(
  summary: ZoneAnalyticsSummary,
): readonly { readonly label: string; readonly value: string }[] {
  const metrics = summary.metrics
  return [
    {
      label: 'Средняя плотность',
      value: formatDensity(metrics.averageDensity),
    },
    {
      label: 'Пиковая плотность',
      value: formatDensity(metrics.peakDensity),
    },
    {
      label: 'Средняя скорость',
      value: formatSpeed(metrics.averageSpeedMps),
    },
    {
      label: 'Среднее время посещения',
      value: formatDuration(summary.averageVisitDurationS),
    },
    {
      label: 'Фактическое наблюдение',
      value: formatDuration(summary.observedDurationS),
    },
    {
      label: 'Входы',
      value: `${metrics.entrances} чел.`,
    },
    {
      label: 'Выходы',
      value: `${metrics.exits} чел.`,
    },
    {
      label: 'Завершённые проходы',
      value: `${metrics.completedVisits} шт.`,
    },
    {
      label: 'Длительности завершённых посещений',
      value: formatCompletedDurations(metrics.completedVisitDurationsS),
    },
  ]
}
