import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { SectionPage } from '@/components/section-page'
import { getSection } from '@/lib/sections'
import { MapCanvas, type MapCanvasViewChange } from '@/renderer/map-canvas'
import { useEditorStore } from '@/state/editorStore'

export const Route = createFileRoute('/maps')({
  component: MapsPage,
})

function MapsPage() {
  const section = getSection('maps')
  const map = useEditorStore((state) => state.maps.draft)
  const [view, setView] = useState<MapCanvasViewChange | null>(null)

  const statusText = view
    ? `Масштаб: ${view.camera.zoom.toFixed(2)} px/м · Центр: ${view.camera.center.x.toFixed(2)}, ${view.camera.center.y.toFixed(2)} м · Холст: ${Math.round(view.viewport.cssWidth)}×${Math.round(view.viewport.cssHeight)} CSS × DPR ${view.viewport.dpr.toFixed(2)}`
    : 'Камера: ожидание размеров холста…'

  return (
    <SectionPage section={section} workspaceBadge="PixiJS v8">
      <div className="space-y-3">
        <div className="overflow-hidden rounded-md border">
          <MapCanvas
            map={map}
            className="h-[65vh] min-h-[420px] w-full"
            ariaLabel="Рабочая область карты"
            onViewChange={setView}
          />
        </div>

        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            WASD или стрелки — перемещение камеры; колесо — масштаб к курсору; Space + ЛКМ или средняя кнопка —
            панорама. Жесты панорамы не создают и не выбирают объекты.
          </p>
          <p
            data-testid="camera-status"
            data-zoom={view ? view.camera.zoom.toFixed(6) : undefined}
            data-center-x={view ? view.camera.center.x.toFixed(6) : undefined}
            data-center-y={view ? view.camera.center.y.toFixed(6) : undefined}
            data-css-width={view ? view.viewport.cssWidth.toFixed(3) : undefined}
            data-css-height={view ? view.viewport.cssHeight.toFixed(3) : undefined}
            data-dpr={view ? view.viewport.dpr.toFixed(3) : undefined}
            className="font-mono text-xs"
          >
            {statusText}
          </p>
          {!map && (
            <p className="text-xs">Карта не открыта: отображается сетка рабочей области.</p>
          )}
        </div>
      </div>
    </SectionPage>
  )
}
