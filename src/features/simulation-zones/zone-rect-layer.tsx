import type { CSSProperties } from 'react'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type { Vec2 } from '@/models/common'
import { worldToScreen } from '@/renderer/camera'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import { cn } from '@/lib/utils'
import {
  ZONE_RESIZE_HANDLES,
  zoneHandlePosition,
  type ZoneRect,
  type ZoneResizePreview,
} from './geometry'

export interface ZoneRectLayerProps {
  /** Состояние общей камеры и viewport из onViewChange общего canvas. */
  readonly view: MapCanvasViewChange | null
  readonly zones: readonly ZoneAnalyticsConfig[]
  readonly selectedZoneId?: string | null
  readonly draftRect?: ZoneRect | null
  readonly resizePreview?: ZoneResizePreview | null
  readonly editable?: boolean
  readonly className?: string
}

const COLORS = {
  zone: 'var(--canvas-zone)',
  zoneFill: 'var(--canvas-zone-fill)',
  selection: 'var(--canvas-selection)',
  background: 'var(--canvas-background)',
  foreground: 'var(--foreground)',
  muted: 'var(--muted-foreground)',
} as const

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

function roundCoordinate(value: number): string {
  return Number.isFinite(value) ? value.toFixed(4) : ''
}

export function ZoneRectLayer({
  view,
  zones,
  selectedZoneId = null,
  draftRect = null,
  resizePreview = null,
  editable = false,
  className,
}: ZoneRectLayerProps) {
  if (!view) return null
  const { camera, viewport } = view
  const toScreen = (point: Vec2): Vec2 =>
    worldToScreen(point, camera, viewport)

  const toScreenRect = (
    rect: ZoneRect,
  ): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } => {
    const topLeft = toScreen({ x: rect.x, y: rect.y })
    const bottomRight = toScreen({
      x: rect.x + rect.width,
      y: rect.y + rect.height,
    })
    return {
      x: Math.min(topLeft.x, bottomRight.x),
      y: Math.min(topLeft.y, bottomRight.y),
      width: Math.abs(bottomRight.x - topLeft.x),
      height: Math.abs(bottomRight.y - topLeft.y),
    }
  }

  const selectedZone =
    zones.find((zone) => zone.id === selectedZoneId) ?? null
  const selectedRect =
    resizePreview && resizePreview.zoneId === selectedZoneId
      ? resizePreview.rect
      : selectedZone?.rect ?? null

  const orderedZones = selectedZone
    ? [
        ...zones.filter((zone) => zone.id !== selectedZone.id),
        selectedZone,
      ]
    : zones

  return (
    <svg
      className={cn(
        'pointer-events-none absolute inset-0 h-full w-full overflow-visible select-none',
        className,
      )}
      width={viewport.cssWidth}
      height={viewport.cssHeight}
      aria-hidden="true"
      data-testid="zone-rect-layer"
    >
      {orderedZones.map((zone) => {
        const rect =
          resizePreview && resizePreview.zoneId === zone.id
            ? resizePreview.rect
            : zone.rect
        const screen = toScreenRect(rect)
        const selected = zone.id === selectedZoneId
        const labelPosition = toScreen({ x: rect.x, y: rect.y })
        return (
          <g
            key={zone.id}
            data-testid={`zone-rect-${zone.id}`}
            data-zone-id={zone.id}
            data-selected={selected ? 'true' : 'false'}
            data-x={roundCoordinate(rect.x)}
            data-y={roundCoordinate(rect.y)}
            data-width={roundCoordinate(rect.width)}
            data-height={roundCoordinate(rect.height)}
          >
            <rect
              x={screen.x}
              y={screen.y}
              width={screen.width}
              height={screen.height}
              fill={COLORS.zoneFill}
              stroke={selected ? COLORS.selection : COLORS.zone}
              strokeWidth={selected ? 2.5 : 1.5}
              vectorEffect="non-scaling-stroke"
            />
            <text
              x={labelPosition.x + 6}
              y={labelPosition.y - 6}
              fill={COLORS.foreground}
              style={labelStyle(11)}
            >
              {zone.name || zone.id}
              {selected
                ? ` · ${rect.width.toFixed(2)}×${rect.height.toFixed(2)} м`
                : ''}
            </text>
          </g>
        )
      })}

      {selectedRect && editable && (
        <g data-testid="zone-resize-handles">
          {ZONE_RESIZE_HANDLES.map((handle) => {
            const point = toScreen(zoneHandlePosition(selectedRect, handle))
            return (
              <rect
                key={handle}
                data-testid={`zone-resize-handle-${handle}`}
                data-handle={handle}
                x={point.x - 4}
                y={point.y - 4}
                width={8}
                height={8}
                fill={COLORS.background}
                stroke={COLORS.selection}
                strokeWidth={1.5}
              />
            )
          })}
        </g>
      )}

      {draftRect && (
        <g
          data-testid="zone-rect-draft"
          data-x={roundCoordinate(draftRect.x)}
          data-y={roundCoordinate(draftRect.y)}
          data-width={roundCoordinate(draftRect.width)}
          data-height={roundCoordinate(draftRect.height)}
        >
          {(() => {
            const screen = toScreenRect(draftRect)
            return (
              <rect
                x={screen.x}
                y={screen.y}
                width={screen.width}
                height={screen.height}
                fill={COLORS.zoneFill}
                stroke={COLORS.selection}
                strokeWidth={2}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
              />
            )
          })()}
          <text
            x={toScreen({ x: draftRect.x, y: draftRect.y }).x + 6}
            y={toScreen({ x: draftRect.x, y: draftRect.y }).y - 6}
            fill={COLORS.muted}
            style={labelStyle(11)}
          >
            {draftRect.width.toFixed(2)}×{draftRect.height.toFixed(2)} м
          </text>
        </g>
      )}
    </svg>
  )
}
