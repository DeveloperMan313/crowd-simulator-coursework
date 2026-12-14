import type { CSSProperties } from 'react'
import type { Vec2 } from '@/models/common'
import type { MapEditorController } from '@/features/map-editor'
import { measureDraft, measureObstacle, previewPointOnGrid } from '@/features/map-editor'
import { worldToScreen } from '@/renderer/camera'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'

interface MapEditorOverlayProps {
  editor: MapEditorController
  view: MapCanvasViewChange | null
  cursorWorld: Vec2 | null
  shiftKey?: boolean
}

const COLORS = {
  selection: 'var(--canvas-selection)',
  obstacle: 'var(--canvas-obstacle)',
  point: 'var(--canvas-point)',
  background: 'var(--canvas-background)',
  foreground: 'var(--foreground)',
  muted: 'var(--muted-foreground)',
} as const

function formatLength(meters: number): string {
  if (!Number.isFinite(meters)) return '— м'
  return `${meters.toFixed(2)} м`
}

function pointsAttribute(points: readonly Vec2[]): string {
  return points.map((point) => `${point.x},${point.y}`).join(' ')
}

function labelStyle(fontSize: number): CSSProperties {
  return {
    fontSize,
    fontVariantNumeric: 'tabular-nums',
    paintOrder: 'stroke',
    stroke: COLORS.background,
    strokeWidth: 3,
    strokeLinejoin: 'round',
    userSelect: 'none',
  }
}

export function MapEditorOverlay({ editor, view, cursorWorld, shiftKey = false }: MapEditorOverlayProps) {
  if (!view) return null
  const map = editor.map
  if (!map) return null

  const toScreen = (point: Vec2): Vec2 =>
    worldToScreen(point, view.camera, view.viewport)
  const selection = editor.selection
  const draft = editor.obstacleDraft
  const mode = editor.mode
  const pointTool = editor.pointTool

  const selectedObstacle =
    selection?.kind === 'obstacle'
      ? map.obstacles.find((obstacle) => obstacle.id === selection.obstacleId) ?? null
      : null
  const selectedPoint =
    selection?.kind === 'point'
      ? map.points.find((point) => point.id === selection.pointId) ?? null
      : null
  const selectedVertexIndex =
    selection?.kind === 'obstacle' ? selection.vertexIndex : null

  const draftScreenVertices = draft
    ? draft.vertices.map((vertex) => toScreen(vertex))
    : []
  const previewWorld = cursorWorld
    ? previewPointOnGrid(cursorWorld, {
        snapEnabled: editor.snapToGrid,
        shiftKey,
        stepMeters: editor.gridStepMeters,
        origin: { x: map.bounds.x, y: map.bounds.y },
      })
    : null
  const cursorScreen = previewWorld ? toScreen(previewWorld) : null
  const draftPreviewScreen =
    draft && previewWorld && draft.vertices.length > 0
      ? [...draftScreenVertices, cursorScreen!]
      : draftScreenVertices
  const draftMeasurement =
    draft && mode === 'create-obstacle'
      ? measureDraft(draft, previewWorld)
      : null

  const selectedObstacleScreen = selectedObstacle
    ? selectedObstacle.vertices.map((vertex) => toScreen(vertex))
    : []
  const selectedMeasurement = selectedObstacle
    ? measureObstacle(selectedObstacle)
    : null

  return (
    <svg
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible select-none"
      width={view.viewport.cssWidth}
      height={view.viewport.cssHeight}
      aria-hidden="true"
      data-testid="map-editor-overlay"
    >
      {/* Вершины всех препятствий остаются видимыми для точного редактирования. */}
      {mode !== 'create-obstacle' &&
        map.obstacles.flatMap((obstacle) =>
          obstacle.vertices.map((vertex, vertexIndex) => {
            const screen = toScreen(vertex)
            const isSelectedVertex =
              selection?.kind === 'obstacle' &&
              selection.obstacleId === obstacle.id &&
              selection.vertexIndex === vertexIndex
            if (isSelectedVertex) return null
            return (
              <circle
                key={`vertex-${obstacle.id}-${vertexIndex}`}
                cx={screen.x}
                cy={screen.y}
                r={selection?.kind === 'obstacle' && selection.obstacleId === obstacle.id ? 4 : 3}
                fill={COLORS.background}
                stroke={
                  selection?.kind === 'obstacle' && selection.obstacleId === obstacle.id
                    ? COLORS.selection
                    : COLORS.obstacle
                }
                strokeWidth={1.5}
              />
            )
          }),
        )}

      {selectedObstacle && selectedObstacleScreen.length > 0 && (
        <g data-testid="overlay-selected-obstacle">
          {selectedObstacle.closed && selectedObstacleScreen.length >= 3 ? (
            <polygon
              points={pointsAttribute(selectedObstacleScreen)}
              fill={COLORS.selection}
              fillOpacity={0.08}
              stroke={COLORS.selection}
              strokeWidth={2.5}
              strokeLinejoin="round"
            />
          ) : (
            <polyline
              points={pointsAttribute(selectedObstacleScreen)}
              fill="none"
              stroke={COLORS.selection}
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {selectedMeasurement?.edgeLengthsMeters.map((length, index) => {
            const start = selectedObstacle.vertices[index]!
            const end = selectedObstacle.closed
              ? selectedObstacle.vertices[
                  (index + 1) % selectedObstacle.vertices.length
                ]!
              : selectedObstacle.vertices[index + 1]
            if (!end) return null
            const midpoint = toScreen({
              x: (start.x + end.x) / 2,
              y: (start.y + end.y) / 2,
            })
            return (
              <text
                key={`edge-length-${selectedObstacle.id}-${index}`}
                x={midpoint.x + 5}
                y={midpoint.y - 5}
                fill={COLORS.muted}
                style={labelStyle(10)}
              >
                {formatLength(length)}
              </text>
            )
          })}

          {selectedMeasurement && selectedObstacleScreen[0] && (
            <text
              x={selectedObstacleScreen[0].x + 10}
              y={selectedObstacleScreen[0].y - 12}
              fill={COLORS.foreground}
              style={labelStyle(12)}
              data-testid="selected-obstacle-length"
            >
              {selectedObstacle.closed ? 'Периметр' : 'Длина'}:{' '}
              {formatLength(selectedMeasurement.lengthMeters)}
            </text>
          )}

          {selectedObstacle.vertices.map((vertex, vertexIndex) => {
            const screen = toScreen(vertex)
            const selected = vertexIndex === selectedVertexIndex
            return (
              <g key={`selected-vertex-${selectedObstacle.id}-${vertexIndex}`}>
                <circle
                  cx={screen.x}
                  cy={screen.y}
                  r={selected ? 6.5 : 4}
                  fill={selected ? COLORS.selection : COLORS.background}
                  stroke={selected ? COLORS.background : COLORS.selection}
                  strokeWidth={selected ? 2 : 1.5}
                />
                {selected && (
                  <text
                    x={screen.x + 10}
                    y={screen.y + 16}
                    fill={COLORS.foreground}
                    style={labelStyle(11)}
                    data-testid="selected-vertex-coordinates"
                  >
                    {vertex.x.toFixed(2)}; {vertex.y.toFixed(2)} м
                  </text>
                )}
              </g>
            )
          })}
        </g>
      )}

      {selectedPoint && (
        <g data-testid="overlay-selected-point">
          {(() => {
            const screen = toScreen(selectedPoint.position)
            return (
              <>
                <circle
                  cx={screen.x}
                  cy={screen.y}
                  r={10}
                  fill="none"
                  stroke={COLORS.selection}
                  strokeWidth={2}
                />
                <text
                  x={screen.x + 12}
                  y={screen.y - 10}
                  fill={COLORS.foreground}
                  style={labelStyle(12)}
                >
                  {selectedPoint.name} ({selectedPoint.position.x.toFixed(2)};{' '}
                  {selectedPoint.position.y.toFixed(2)} м)
                </text>
              </>
            )
          })()}
        </g>
      )}

      {draft && mode === 'create-obstacle' && draftScreenVertices.length > 0 && (
        <g data-testid="overlay-obstacle-draft">
          {draft.closed &&
          draftPreviewScreen.length >= 3 &&
          mode === 'create-obstacle' ? (
            <polygon
              points={pointsAttribute(draftPreviewScreen)}
              fill={COLORS.selection}
              fillOpacity={0.1}
              stroke={COLORS.selection}
              strokeWidth={2}
              strokeDasharray="6 4"
            />
          ) : (
            <polyline
              points={pointsAttribute(draftPreviewScreen)}
              fill="none"
              stroke={COLORS.selection}
              strokeWidth={2}
              strokeDasharray={cursorWorld ? '6 4' : undefined}
            />
          )}
          {cursorWorld && draft.closed && draftPreviewScreen.length >= 3 && (
            <line
              x1={draftPreviewScreen.at(-1)!.x}
              y1={draftPreviewScreen.at(-1)!.y}
              x2={draftPreviewScreen[0]!.x}
              y2={draftPreviewScreen[0]!.y}
              stroke={COLORS.selection}
              strokeWidth={1.5}
              strokeDasharray="4 4"
            />
          )}
          {draftScreenVertices.map((screen, index) => (
            <circle
              key={`draft-vertex-${index}`}
              cx={screen.x}
              cy={screen.y}
              r={4.5}
              fill={COLORS.selection}
              stroke={COLORS.background}
              strokeWidth={1.5}
            />
          ))}
          {cursorScreen && (
            <circle
              cx={cursorScreen.x}
              cy={cursorScreen.y}
              r={3.5}
              fill="none"
              stroke={COLORS.selection}
              strokeWidth={1.5}
              strokeDasharray="3 2"
              data-testid="overlay-draft-preview-point"
              data-world-x={previewWorld?.x}
              data-world-y={previewWorld?.y}
            />
          )}
          {draftMeasurement && (
            <text
              x={(cursorScreen ?? draftScreenVertices.at(-1)!).x + 12}
              y={(cursorScreen ?? draftScreenVertices.at(-1)!).y - 12}
              fill={COLORS.foreground}
              style={labelStyle(12)}
              data-testid="draft-length"
            >
              {draft.closed ? 'Периметр' : 'Длина'}:{' '}
              {formatLength(draftMeasurement.lengthMeters)}
            </text>
          )}
        </g>
      )}

      {mode === 'create-point' && cursorScreen && (
        <g
          data-testid="overlay-point-preview"
          data-world-x={previewWorld?.x}
          data-world-y={previewWorld?.y}
        >
          <line
            x1={cursorScreen.x - 8}
            y1={cursorScreen.y}
            x2={cursorScreen.x + 8}
            y2={cursorScreen.y}
            stroke={COLORS.point}
            strokeWidth={1.5}
          />
          <line
            x1={cursorScreen.x}
            y1={cursorScreen.y - 8}
            x2={cursorScreen.x}
            y2={cursorScreen.y + 8}
            stroke={COLORS.point}
            strokeWidth={1.5}
          />
          <circle
            cx={cursorScreen.x}
            cy={cursorScreen.y}
            r={6}
            fill="none"
            stroke={COLORS.point}
            strokeWidth={1.5}
            strokeDasharray="3 2"
          />
          {pointTool && (
            <text
              x={cursorScreen.x + 12}
              y={cursorScreen.y - 10}
              fill={COLORS.foreground}
              style={labelStyle(12)}
            >
              {pointTool.name}
            </text>
          )}
        </g>
      )}
    </svg>
  )
}
