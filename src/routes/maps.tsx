import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMapEditor, visibleGridStepMeters } from '@/features/map-editor'
import { MapDialogs } from '@/features/map-editor-ui/map-dialogs'
import { MapEditorOverlay } from '@/features/map-editor-ui/map-editor-overlay'
import { MapEditorPanel } from '@/features/map-editor-ui/map-editor-panel'
import { useMapDocuments } from '@/features/map-editor-ui/use-map-documents'
import { useMapFlowField } from '@/features/map-editor-ui/use-map-flow-field'
import { screenToWorld } from '@/renderer/camera'
import type { CanvasToolHandlers } from '@/renderer/camera-controller'
import { MapCanvas, type MapCanvasViewChange } from '@/renderer/map-canvas'
import type { Vec2 } from '@/models/common'

export const Route = createFileRoute('/maps')({
  component: MapsPage,
})

export function MapsPage() {
  const editor = useMapEditor({ attachKeyboard: false })
  const documents = useMapDocuments(editor)
  const [view, setView] = useState<MapCanvasViewChange | null>(null)
  const [cursorClient, setCursorClient] = useState<Vec2 | null>(null)
  const [shiftHeld, setShiftHeld] = useState(false)
  const mapAreaRef = useRef<HTMLDivElement>(null)
  const modalOpen =
    documents.pendingReplacement !== null || documents.pendingImport !== null
  const lockedRef = useRef(false)
  const locked = documents.busy || modalOpen
  lockedRef.current = locked

  useEffect(() => {
    editor.setInteractionLocked(locked)
  }, [editor, locked])

  useEffect(() => {
    return () => {
      editor.setInteractionLocked(false)
    }
  }, [editor])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Shift') setShiftHeld(true)
      if (lockedRef.current) return
      editor.handleKeyDown(event)
    }
    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.key === 'Shift') setShiftHeld(false)
    }
    const handleBlur = (): void => {
      setShiftHeld(false)
    }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', handleBlur)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', handleBlur)
    }
  }, [editor])

  const canvasToolHandlers = useMemo<CanvasToolHandlers>(
    () => ({
      onPointerDown: (event) => {
        if (!lockedRef.current) editor.toolHandlers.onPointerDown?.(event)
      },
      onPointerMove: (event) => {
        if (!lockedRef.current) editor.toolHandlers.onPointerMove?.(event)
      },
      onPointerUp: (event) => {
        if (!lockedRef.current) editor.toolHandlers.onPointerUp?.(event)
      },
      onPointerCancel: (event) => {
        if (!lockedRef.current) editor.toolHandlers.onPointerCancel?.(event)
      },
    }),
    [editor],
  )

  const handleViewChange = useCallback(
    (next: MapCanvasViewChange) => {
      setView(next)
      editor.setViewZoom(next.camera.zoom)
    },
    [editor],
  )

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      setShiftHeld(event.shiftKey)
      if (editor.mode !== 'create-obstacle' && editor.mode !== 'create-point') {
        setCursorClient(null)
        return
      }
      setCursorClient({ x: event.clientX, y: event.clientY })
    },
    [editor],
  )

  const handlePointerLeave = useCallback(() => {
    setCursorClient(null)
  }, [])

  const map = editor.map
  const selection = editor.selection
  const flowField = useMapFlowField(map, selection?.kind === 'point' ? selection.pointId : null)
  const cursorWorld = useMemo(() => {
    if (!cursorClient || !view || !mapAreaRef.current) return null
    const rect = mapAreaRef.current.getBoundingClientRect()
    return screenToWorld(
      { x: cursorClient.x - rect.left, y: cursorClient.y - rect.top },
      view.camera,
      view.viewport,
    )
  }, [cursorClient, view])
  const boundsX = map?.bounds.x ?? 0
  const boundsY = map?.bounds.y ?? 0
  const zoom = view?.camera.zoom ?? editor.viewZoom
  const visibleGridStep = visibleGridStepMeters(editor.gridStepMeters, zoom)
  const canvasGrid = useMemo(
    () =>
      map
        ? { stepMeters: visibleGridStep, origin: { x: boundsX, y: boundsY } }
        : null,
    [map, visibleGridStep, boundsX, boundsY],
  )
  const statusText = view
    ? `Масштаб: ${view.camera.zoom.toFixed(2)} px/м · Центр: ${view.camera.center.x.toFixed(2)}, ${view.camera.center.y.toFixed(2)} м · Холст: ${Math.round(view.viewport.cssWidth)}×${Math.round(view.viewport.cssHeight)} CSS`
    : 'Камера: ожидание размеров холста…'

  return (
    <div className="flex h-[calc(100dvh-3.5625rem)] min-h-[32rem] w-full flex-col md:flex-row">
      <MapEditorPanel
        editor={editor}
        documents={documents}
        inactive={modalOpen}
        flowField={flowField}
      />

      <main
        inert={modalOpen || undefined}
        aria-hidden={modalOpen || undefined}
        className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--canvas-background)]"
      >
        <div
          ref={mapAreaRef}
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
          data-grid-step={visibleGridStep}
          data-grid-origin-x={boundsX}
          data-grid-origin-y={boundsY}
          onContextMenu={(event) => event.preventDefault()}
          onDoubleClickCapture={(event) => {
            if (lockedRef.current) {
              event.preventDefault()
              event.stopPropagation()
            }
          }}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
        >
          <MapCanvas
            map={map}
            grid={canvasGrid}
            interactive={!modalOpen && !documents.busy}
            className="h-full w-full"
            ariaLabel="Рабочая область карты"
            toolHandlers={canvasToolHandlers}
            onViewChange={handleViewChange}
            createLayer={flowField.createLayer}
          />
        </div>

        <MapEditorOverlay
          editor={editor}
          view={view}
          cursorWorld={cursorWorld}
          shiftKey={shiftHeld}
        />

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
