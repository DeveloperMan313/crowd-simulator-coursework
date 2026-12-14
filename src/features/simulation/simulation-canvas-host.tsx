import {
  SimulationCanvas,
  type SimulationCanvasProps,
} from '@/features/simulation-canvas'
import { MapCanvas } from '@/renderer/map-canvas'

export interface SimulationCanvasHostProps extends SimulationCanvasProps {
  /** Пока переиспользуемый компонент не готов, показывается обычный MapCanvas. */
  readonly canvasReady?: boolean
}

export function SimulationCanvasHost({
  map,
  snapshot,
  agents,
  schedule,
  onSelectAgent,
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
      className={className ?? 'h-full w-full'}
      ariaLabel={ariaLabel ?? 'Рабочая область симуляции'}
    />
  )
}
