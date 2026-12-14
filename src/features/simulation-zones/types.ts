import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type { SimulationRunStatus } from '@/engine/core'

/** Фаза эксперимента для режима работы панели и слоя зон. */
export type SimulationZonesPhase = 'setup' | 'running' | 'paused' | 'completed'

/** Инструмент взаимодействия с прямоугольными зонами на общем canvas. */
export type ZoneToolMode = 'select' | 'create'

export interface ZonePendingActionCreate {
  readonly kind: 'create'
  readonly zone: ZoneAnalyticsConfig
}

export interface ZonePendingActionUpdate {
  readonly kind: 'update'
  readonly zone: ZoneAnalyticsConfig
}

export interface ZonePendingActionDelete {
  readonly kind: 'delete'
  readonly zone: ZoneAnalyticsConfig
}

/** Действие с зоной, требующее подтверждения после старта эксперимента. */
export type ZonePendingAction =
  | ZonePendingActionCreate
  | ZonePendingActionUpdate
  | ZonePendingActionDelete

export function zonesPhaseFromRunStatus(
  status: SimulationRunStatus,
): SimulationZonesPhase {
  if (status === 'idle') return 'setup'
  if (status === 'paused') return 'paused'
  if (
    status === 'completed' ||
    status === 'cancelled' ||
    status === 'failed'
  ) {
    return 'completed'
  }
  return 'running'
}

/** Правка зон разрешена до старта и на паузе. */
export function canEditZonesInPhase(phase: SimulationZonesPhase): boolean {
  return phase === 'setup' || phase === 'paused'
}

/** После старта изменение/удаление/создание требует подтверждения на паузе. */
export function zoneEditRequiresConfirmation(
  phase: SimulationZonesPhase,
): boolean {
  return phase === 'paused'
}
