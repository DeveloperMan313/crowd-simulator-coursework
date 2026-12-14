import type { Vec2 } from '@/models/common'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import {
  worldToScreen,
  type CameraState,
  type CanvasViewport,
} from '@/renderer/camera'

export type ZoneRect = ZoneAnalyticsConfig['rect']

export type ZoneResizeHandle =
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w'

export const ZONE_RESIZE_HANDLES: readonly ZoneResizeHandle[] = [
  'nw',
  'n',
  'ne',
  'e',
  'se',
  's',
  'sw',
  'w',
]

export const DEFAULT_ZONE_HANDLE_TOLERANCE_PX = 8
export const MIN_ZONE_RECT_SIZE_M = 1e-3

export interface ZoneResizePreview {
  readonly zoneId: string
  readonly rect: ZoneRect
}

export function normalizeZoneRect(start: Vec2, end: Vec2): ZoneRect {
  const x = Math.min(start.x, end.x)
  const y = Math.min(start.y, end.y)
  return {
    x,
    y,
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
}

export function zoneRectArea(rect: ZoneRect): number {
  return rect.width * rect.height
}

export function zoneRectsEqual(a: ZoneRect, b: ZoneRect): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  )
}

/** Полуоткрытый прямоугольник [x, x+w) × [y, y+h), как в накопителе. */
export function zoneRectContainsPoint(rect: ZoneRect, point: Vec2): boolean {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  )
}

export function zoneHandlePosition(
  rect: ZoneRect,
  handle: ZoneResizeHandle,
): Vec2 {
  const left = rect.x
  const right = rect.x + rect.width
  const top = rect.y
  const bottom = rect.y + rect.height
  const centerX = left + rect.width / 2
  const centerY = top + rect.height / 2
  switch (handle) {
    case 'nw':
      return { x: left, y: top }
    case 'n':
      return { x: centerX, y: top }
    case 'ne':
      return { x: right, y: top }
    case 'e':
      return { x: right, y: centerY }
    case 'se':
      return { x: right, y: bottom }
    case 's':
      return { x: centerX, y: bottom }
    case 'sw':
      return { x: left, y: bottom }
    case 'w':
      return { x: left, y: centerY }
  }
}

/**
 * Меняет выбранную грань/угол прямоугольника. Минимальный размер не даёт
 * получить нулевую или отрицательную ширину/высоту.
 */
export function resizeZoneRect(
  rect: ZoneRect,
  handle: ZoneResizeHandle,
  pointer: Vec2,
  minSize: number = MIN_ZONE_RECT_SIZE_M,
): ZoneRect {
  const left = rect.x
  const right = rect.x + rect.width
  const top = rect.y
  const bottom = rect.y + rect.height
  const safeMin = Number.isFinite(minSize) && minSize > 0 ? minSize : 1e-6

  let nextLeft = left
  let nextRight = right
  let nextTop = top
  let nextBottom = bottom

  if (handle === 'nw' || handle === 'w' || handle === 'sw') {
    nextLeft = Math.min(pointer.x, right - safeMin)
  }
  if (handle === 'ne' || handle === 'e' || handle === 'se') {
    nextRight = Math.max(pointer.x, left + safeMin)
  }
  if (handle === 'nw' || handle === 'n' || handle === 'ne') {
    nextTop = Math.min(pointer.y, bottom - safeMin)
  }
  if (handle === 'sw' || handle === 's' || handle === 'se') {
    nextBottom = Math.max(pointer.y, top + safeMin)
  }

  return {
    x: nextLeft,
    y: nextTop,
    width: nextRight - nextLeft,
    height: nextBottom - nextTop,
  }
}

/** Верхняя зона — последняя в списке (порядок отрисовки). */
export function pickZoneAtPoint(
  zones: readonly ZoneAnalyticsConfig[],
  point: Vec2,
): ZoneAnalyticsConfig | null {
  for (let index = zones.length - 1; index >= 0; index -= 1) {
    const zone = zones[index]!
    if (zoneRectContainsPoint(zone.rect, point)) return zone
  }
  return null
}

/** Ближайший маркер границы в экранных пикселях через общую камеру. */
export function pickZoneResizeHandle(
  rect: ZoneRect,
  screenPoint: Vec2,
  camera: CameraState,
  viewport: CanvasViewport,
  tolerancePx: number = DEFAULT_ZONE_HANDLE_TOLERANCE_PX,
): ZoneResizeHandle | null {
  if (!Number.isFinite(tolerancePx) || tolerancePx <= 0) return null
  let best: ZoneResizeHandle | null = null
  let bestDistance = tolerancePx
  for (const handle of ZONE_RESIZE_HANDLES) {
    const world = zoneHandlePosition(rect, handle)
    const screen = worldToScreen(world, camera, viewport)
    const distance = Math.hypot(
      screen.x - screenPoint.x,
      screen.y - screenPoint.y,
    )
    if (distance <= bestDistance) {
      best = handle
      bestDistance = distance
    }
  }
  return best
}

export function nextZoneId(
  existingZones: readonly ZoneAnalyticsConfig[],
): string {
  const ids = new Set(existingZones.map((zone) => zone.id))
  let index = 1
  while (ids.has(`zone-${index}`)) index += 1
  return `zone-${index}`
}
