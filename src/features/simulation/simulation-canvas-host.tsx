import {
  SimulationCanvas,
  type SimulationCanvasProps,
} from '@/features/simulation-canvas'
import type { CanvasToolHandlers } from '@/renderer/camera-controller'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import { MapCanvas } from '@/renderer/map-canvas'

export interface SimulationCanvasHostProps extends SimulationCanvasProps {
  /** Пока переиспользуемый компонент не готов, показывается обычный MapCanvas. */
  readonly canvasReady?: boolean
  /** Состояние общей камеры для слоя зон. */
  readonly onViewChange?: (view: MapCanvasViewChange | null) => void
  /** Обёртка обработчиков: зоны получают приоритет и делегируют выбор агента. */
  readonly wrapToolHandlers?: (
    base: CanvasToolHandlers,
  ) => CanvasToolHandlers
}

export function SimulationCanvasHost({
  map,
  snapshot,
  agents,
  schedule,
  onSelectAgent,
  selectedPointId,
  onSelectPoint,
  flowField,
  flowFieldEnabled,
  onFlowFieldEnabledChange,
  flowFieldUnavailableReason,
  onViewChange,
  wrapToolHandlers,
  canvasReady = true,
  className,
  ariaLabel,
}: SimulationCanvasHostProps) {
  if (!canvasReady) {
    return (
      <MapCanvas
        map={map ?? null}
        className={className ?? 'h-full w-full'}
        ariaLabel={ariaLabel ?? 'Рабочая область симуляции'}
      />
    )
  }

  return (
    <SimulationCanvas
      map={map ?? null}
      snapshot={snapshot ?? null}
      agents={agents}
      schedule={schedule ?? null}
      onSelectAgent={onSelectAgent}
      selectedPointId={selectedPointId}
      onSelectPoint={onSelectPoint}
      flowField={flowField}
      flowFieldEnabled={flowFieldEnabled}
      onFlowFieldEnabledChange={onFlowFieldEnabledChange}
      flowFieldUnavailableReason={flowFieldUnavailableReason}
      onViewChange={onViewChange}
      wrapToolHandlers={wrapToolHandlers}
      className={className ?? 'h-full w-full'}
      ariaLabel={ariaLabel ?? 'Рабочая область симуляции'}
    />
  )
}
