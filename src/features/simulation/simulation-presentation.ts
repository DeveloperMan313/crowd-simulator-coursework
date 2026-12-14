import type {
  SimulationPreparationPhase,
  SimulationRunStatus,
} from '@/engine/core'

export const RUN_STATUS_LABELS: Record<SimulationRunStatus, string> = {
  idle: 'Ожидание',
  preparing: 'Подготовка',
  paused: 'Пауза',
  running: 'Выполняется',
  completed: 'Завершено',
  cancelled: 'Отменено',
  failed: 'Ошибка',
}

export const PREPARATION_PHASE_LABELS: Record<
  SimulationPreparationPhase,
  string
> = {
  grid: 'Сетка',
  fields: 'Поле цели',
  runtime: 'Среда расчёта',
  complete: 'Готово',
}

export function formatPercent(fraction: number): string {
  if (!Number.isFinite(fraction)) return '0%'
  return `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`
}
