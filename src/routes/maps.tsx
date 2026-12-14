import { useCallback, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMapEditor } from '@/features/map-editor'
import { MapDialogs } from '@/features/map-editor-ui/map-dialogs'
import { MapEditorOverlay } from '@/features/map-editor-ui/map-editor-overlay'
import { MapEditorPanel } from '@/features/map-editor-ui/map-editor-panel'
import { useMapDocuments } from '@/features/map-editor-ui/use-map-documents'
import { screenToWorld } from '@/renderer/camera'
import { MapCanvas, type MapCanvasViewChange } from '@/renderer/map-canvas'
import type { Vec2 } from '@/models/common'

export const Route = createFileRoute('/maps')({
  component: MapsPage,
})

export function MapsPage() {
  const editor = useMapEditor()
  const documents = useMapDocuments(editor)
  const [view, setView] = useState<MapCanvasViewChange | null>(null)
  const [cursorWorld, setCursorWorld] = useState<Vec2 | null>(null)

  const handleViewChange = useCallback(
    (next: MapCanvasViewChange) => {
      setView(next)
      editor.setViewZoom(next.camera.zoom)
    },
    [editor],
  )

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!view) return
      if (editor.mode !== 'create-obstacle' && editor.mode !== 'create-point') {
        if (cursorWorld !== null) setCursorWorld(null)
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      const screen = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      }
      setCursorWorld(screenToWorld(screen, view.camera, view.viewport))
    },
    [cursorWorld, editor, view],
  )

  const handlePointerLeave = useCallback(() => {
    setCursorWorld(null)
  }, [])

  const map = editor.map
  const statusText = view
    ? `Масштаб: ${view.camera.zoom.toFixed(2)} px/м · Центр: ${view.camera.center.x.toFixed(2)}, ${view.camera.center.y.toFixed(2)} м · Холст: ${Math.round(view.viewport.cssWidth)}×${Math.round(view.viewport.cssHeight)} CSS`
    : 'Камера: ожидание размеров холста…'

  return (
    <div className="flex h-[calc(100dvh-3.5625rem)] min-h-[32rem] w-full flex-col md:flex-row">
      <MapEditorPanel editor={editor} documents={documents} />

      <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--canvas-background)]">
        <div
          className="absolute inset-0"
          data-testid="map-work-area"
          data-map-id={map?.id ?? ''}
          data-mode={editor.mode}
          data-obstacles={map?.obstacles.length ?? 0}
          data-points={map?.points.length ?? 0}
          data-draft-vertices={editor.obstacleDraft?.vertices.length ?? 0}
          data-selection-kind={editor.selection?.kind ?? ''}
          data-can-selection-point-id={
            editor.selection?.kind === 'point' ? editor.selection.pointId : ''
          }
          data-selection-obstacle-id={
            editor.selection?.kind === 'obstacle' ? editor.selection.obstacleId : ''
          }
          data-selection-vertex-index={
            editor.selection?.kind === 'obstacle' && editor.selection.vertexIndex !== null
              ? String(editor.selection.vertexIndex)
              : ''
          }
          onContextMenu={(event) => event.preventDefault()}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        >
          <MapCanvas
            map={map}
            className="h-full w-full"
            ariaLabel="Рабочая область карты"
            toolHandlers={editor.toolHandlers}
            onViewChange={handleViewChange}
          />
        </div>

        <MapEditorOverlay editor={editor} view={view} cursorWorld={cursorWorld} />

        <div className="pointer-events-none absolute top-2 right-2 max-w-[min(28rem,calc(100%-1rem))] rounded-md border bg-card/90 px-2 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur-sm">
          <p
            data-testid="camera-status"
            data-zoom={view ? view.camera.zoom.toFixed(6) : undefined}
            data-center-x={view ? view.camera.center.x.toFixed(6) : undefined}
            data-center-y={view ? view.camera.center.y.toFixed(6) : undefined}
            data-css-width={view ? view.viewport.cssWidth.toFixed(3) : undefined}
            data-css-height={view ? view.viewport.cssHeight.toFixed(3) : undefined}
            data-dpr={view ? view.viewport.dpr.toFixed(3) : undefined}
            className="font-mono"
          >
            {statusText}
          </p>
          {!map && (
            <p className="text-[10px]">
              Карта не открыта: создайте новую, откройте сохранённую или импортируйте JSON.
            </p>
          )}
        </div>
      </main>

      <MapDialogs documents={documents} />
    </div>
  )
}
