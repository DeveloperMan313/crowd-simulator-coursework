import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type { Vec2 } from '@/models/common'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import type {
  CanvasPointerEvent,
  CanvasToolHandlers,
} from '@/renderer/camera-controller'
import {
  MIN_ZONE_RECT_SIZE_M,
  normalizeZoneRect,
  pickZoneAtPoint,
  pickZoneResizeHandle,
  zoneRectsEqual,
  type ZoneRect,
  type ZoneResizeHandle,
  type ZoneResizePreview,
} from './geometry'
import type { ZoneToolMode } from './types'

interface PointerCaptureElement extends EventTarget {
  setPointerCapture?: (pointerId: number) => void
  hasPointerCapture?: (pointerId: number) => boolean
  releasePointerCapture?: (pointerId: number) => void
}

type ActiveInteraction =
  | {
      readonly kind: 'create'
      readonly pointerId: number
      readonly phaseGeneration: number
      readonly start: Vec2
      rect: ZoneRect
      target: PointerCaptureElement | null
    }
  | {
      readonly kind: 'resize'
      readonly pointerId: number
      readonly phaseGeneration: number
      readonly zoneId: string
      readonly handle: ZoneResizeHandle
      readonly original: ZoneRect
      readonly start: Vec2
      rect: ZoneRect
      target: PointerCaptureElement | null
    }

export interface ZoneToolHandlersOptions {
  readonly getZones: () => readonly ZoneAnalyticsConfig[]
  readonly getSelectedZoneId: () => string | null
  readonly getMode: () => ZoneToolMode
  readonly getView: () => MapCanvasViewChange | null
  readonly isEditable: () => boolean
  readonly getPhaseGeneration?: () => number
  readonly isPanActive?: () => boolean
  readonly onSelectZone: (zoneId: string | null) => void
  readonly onCreateRect: (rect: ZoneRect) => void
  readonly onUpdateRect: (zoneId: string, rect: ZoneRect) => void
  readonly onDraftChange?: (rect: ZoneRect | null) => void
  readonly onResizePreview?: (preview: ZoneResizePreview | null) => void
  /** Существующие обработчики общего canvas, которым уступаем не-зонные события. */
  readonly delegate?: CanvasToolHandlers
}

function captureElement(event: CanvasPointerEvent): PointerCaptureElement | null {
  const original = event.originalEvent as
    | (PointerEvent & { currentTarget?: EventTarget | null })
    | undefined
  const target = original?.currentTarget
  if (
    target &&
    typeof (target as PointerCaptureElement).setPointerCapture === 'function'
  ) {
    return target as PointerCaptureElement
  }
  return null
}

function capturePointer(
  target: PointerCaptureElement | null,
  pointerId: number,
): void {
  if (!target?.setPointerCapture) return
  try {
    target.setPointerCapture(pointerId)
  } catch {
    // Синтетические события и тестовая среда могут не поддерживать захват.
  }
}

function releasePointer(
  target: PointerCaptureElement | null,
  pointerId: number,
): void {
  if (
    !target?.hasPointerCapture ||
    !target.releasePointerCapture ||
    !target.hasPointerCapture(pointerId)
  ) {
    return
  }
  try {
    target.releasePointerCapture(pointerId)
  } catch {
    // Захват мог быть уже потерян браузером.
  }
}

function resizeRectByDelta(
  original: ZoneRect,
  handle: ZoneResizeHandle,
  delta: Vec2,
): ZoneRect {
  if (delta.x === 0 && delta.y === 0) return { ...original }
  const safeMin =
    Number.isFinite(MIN_ZONE_RECT_SIZE_M) && MIN_ZONE_RECT_SIZE_M > 0
      ? MIN_ZONE_RECT_SIZE_M
      : 1e-6
  const minWidth =
    original.width > 0 ? Math.min(safeMin, original.width) : safeMin
  const minHeight =
    original.height > 0 ? Math.min(safeMin, original.height) : safeMin

  let x = original.x
  let y = original.y
  let width = original.width
  let height = original.height

  if (handle === 'nw' || handle === 'w' || handle === 'sw') {
    width = original.width - delta.x
    if (width < minWidth) {
      width = minWidth
      x = original.x + original.width - minWidth
    } else {
      x = original.x + delta.x
    }
  } else if (handle === 'ne' || handle === 'e' || handle === 'se') {
    width = original.width + delta.x
    if (width < minWidth) width = minWidth
  }

  if (handle === 'nw' || handle === 'n' || handle === 'ne') {
    height = original.height - delta.y
    if (height < minHeight) {
      height = minHeight
      y = original.y + original.height - minHeight
    } else {
      y = original.y + delta.y
    }
  } else if (handle === 'sw' || handle === 's' || handle === 'se') {
    height = original.height + delta.y
    if (height < minHeight) height = minHeight
  }

  return { x, y, width, height }
}

/**
 * Обработчики инструмента зон для общего CameraController/MapCanvas.
 * Панорама (средняя кнопка и Space+ЛКМ) перехватывается контроллером камеры
 * до этих обработчиков; дополнительно события с isPanActive не обрабатываются.
 */
export function createZoneToolHandlers(
  options: ZoneToolHandlersOptions,
): CanvasToolHandlers & { cancelActiveInteraction: () => void } {
  let active: ActiveInteraction | null = null
  let cancelledPointerId: number | null = null

  const callBase = <K extends keyof CanvasToolHandlers>(
    name: K,
    event: CanvasPointerEvent,
  ): void => {
    options.delegate?.[name]?.(event)
  }

  const isBlockedByPan = (event: CanvasPointerEvent): boolean =>
    options.isPanActive?.() === true || event.originalEvent?.defaultPrevented === true

  const getPhaseGeneration = (): number => options.getPhaseGeneration?.() ?? 0

  const isPhaseCurrent = (generation: number): boolean =>
    options.isEditable() && getPhaseGeneration() === generation

  const clearActive = (current: ActiveInteraction): void => {
    if (current.kind === 'create') {
      options.onDraftChange?.(null)
    } else {
      options.onResizePreview?.(null)
    }
    releasePointer(current.target, current.pointerId)
  }

  const cancelActive = (suppressPointer = false): void => {
    const current = active
    if (!current) return
    active = null
    if (suppressPointer) cancelledPointerId = current.pointerId
    clearActive(current)
  }

  const resizedRectFromPointer = (
    current: Extract<ActiveInteraction, { kind: 'resize' }>,
    pointer: Vec2,
  ): ZoneRect =>
    resizeRectByDelta(current.original, current.handle, {
      x: pointer.x - current.start.x,
      y: pointer.y - current.start.y,
    })

  const finishActive = (event: CanvasPointerEvent, commit: boolean): void => {
    const current = active
    if (!current) return
    if (!isPhaseCurrent(current.phaseGeneration)) {
      cancelActive(true)
      return
    }
    active = null
    if (current.kind === 'create') {
      const rect = normalizeZoneRect(current.start, event.world)
      if (commit && rect.width > 0 && rect.height > 0) {
        options.onCreateRect(rect)
      }
      options.onDraftChange?.(null)
      releasePointer(current.target, current.pointerId)
      return
    }
    const rect = resizedRectFromPointer(current, event.world)
    options.onResizePreview?.(null)
    if (commit && !zoneRectsEqual(current.original, rect)) {
      options.onUpdateRect(current.zoneId, rect)
    }
    releasePointer(current.target, current.pointerId)
  }

  return {
    onPointerDown(event) {
      if (isBlockedByPan(event)) return
      cancelledPointerId = null
      if (!options.isEditable()) {
        if (active !== null) {
          cancelActive(false)
          cancelledPointerId = null
        }
        callBase('onPointerDown', event)
        return
      }
      if (active !== null) {
        if (isPhaseCurrent(active.phaseGeneration)) {
          callBase('onPointerDown', event)
          return
        }
        cancelActive(false)
        cancelledPointerId = null
      }
      if (event.button !== 0) {
        callBase('onPointerDown', event)
        return
      }
      const phaseGeneration = getPhaseGeneration()
      const mode = options.getMode()
      if (mode === 'create') {
        event.originalEvent?.preventDefault?.()
        const start = { x: event.world.x, y: event.world.y }
        const rect = normalizeZoneRect(start, start)
        const target = captureElement(event)
        active = {
          kind: 'create',
          pointerId: event.pointerId,
          phaseGeneration,
          start,
          rect,
          target,
        }
        capturePointer(target, event.pointerId)
        options.onDraftChange?.(rect)
        return
      }

      const zones = options.getZones()
      const selectedId = options.getSelectedZoneId()
      const view = options.getView()
      if (selectedId && view) {
        const selected = zones.find((zone) => zone.id === selectedId)
        if (selected) {
          const handle = pickZoneResizeHandle(
            selected.rect,
            event.screen,
            view.camera,
            view.viewport,
          )
          if (handle) {
            event.originalEvent?.preventDefault?.()
            const target = captureElement(event)
            const original = { ...selected.rect }
            active = {
              kind: 'resize',
              pointerId: event.pointerId,
              phaseGeneration,
              zoneId: selected.id,
              handle,
              original,
              start: { x: event.world.x, y: event.world.y },
              rect: original,
              target,
            }
            capturePointer(target, event.pointerId)
            return
          }
        }
      }

      const hit = pickZoneAtPoint(zones, event.world)
      if (hit) {
        options.onSelectZone(hit.id)
        return
      }
      options.onSelectZone(null)
      callBase('onPointerDown', event)
    },

    onPointerMove(event) {
      if (isBlockedByPan(event)) return
      const current = active
      if (!current) {
        callBase('onPointerMove', event)
        return
      }
      if (!isPhaseCurrent(current.phaseGeneration)) {
        cancelActive(true)
        return
      }
      if (current.pointerId !== event.pointerId) return
      if (current.kind === 'create') {
        current.rect = normalizeZoneRect(current.start, event.world)
        options.onDraftChange?.(current.rect)
        return
      }
      const rect = resizedRectFromPointer(current, event.world)
      if (zoneRectsEqual(current.original, rect)) {
        current.rect = current.original
        options.onResizePreview?.(null)
        return
      }
      current.rect = rect
      options.onResizePreview?.({ zoneId: current.zoneId, rect })
    },

    onPointerUp(event) {
      if (isBlockedByPan(event)) return
      const current = active
      if (!current) {
        if (cancelledPointerId === event.pointerId) {
          cancelledPointerId = null
          return
        }
        callBase('onPointerUp', event)
        return
      }
      if (!isPhaseCurrent(current.phaseGeneration)) {
        cancelActive(true)
        return
      }
      if (current.pointerId !== event.pointerId) return
      if (event.button !== 0) return
      finishActive(event, true)
    },

    onPointerCancel(event) {
      if (isBlockedByPan(event)) return
      const current = active
      if (!current) {
        if (cancelledPointerId === event.pointerId) {
          cancelledPointerId = null
          return
        }
        callBase('onPointerCancel', event)
        return
      }
      if (!isPhaseCurrent(current.phaseGeneration)) {
        cancelActive(true)
        return
      }
      if (current.pointerId !== event.pointerId) return
      finishActive(event, false)
    },

    cancelActiveInteraction() {
      cancelActive(true)
    },
  }
}
