import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type { Vec2 } from '@/models/common'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import type {
  CanvasPointerEvent,
  CanvasToolHandlers,
} from '@/renderer/camera-controller'
import {
  normalizeZoneRect,
  pickZoneAtPoint,
  pickZoneResizeHandle,
  resizeZoneRect,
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
      readonly start: Vec2
      rect: ZoneRect
      target: PointerCaptureElement | null
    }
  | {
      readonly kind: 'resize'
      readonly pointerId: number
      readonly zoneId: string
      readonly handle: ZoneResizeHandle
      readonly original: ZoneRect
      rect: ZoneRect
      moved: boolean
      target: PointerCaptureElement | null
    }

export interface ZoneToolHandlersOptions {
  readonly getZones: () => readonly ZoneAnalyticsConfig[]
  readonly getSelectedZoneId: () => string | null
  readonly getMode: () => ZoneToolMode
  readonly getView: () => MapCanvasViewChange | null
  readonly isEditable: () => boolean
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

/**
 * Обработчики инструмента зон для общего CameraController/MapCanvas.
 * Панорама (средняя кнопка и Space+ЛКМ) перехватывается контроллером камеры
 * до этих обработчиков; дополнительно события с isPanActive не обрабатываются.
 */
export function createZoneToolHandlers(
  options: ZoneToolHandlersOptions,
): CanvasToolHandlers {
  let active: ActiveInteraction | null = null

  const callBase = <K extends keyof CanvasToolHandlers>(
    name: K,
    event: CanvasPointerEvent,
  ): void => {
    options.delegate?.[name]?.(event)
  }

  const isBlockedByPan = (event: CanvasPointerEvent): boolean =>
    options.isPanActive?.() === true || event.originalEvent?.defaultPrevented === true

  const finishActive = (event: CanvasPointerEvent, commit: boolean): void => {
    const current = active
    if (!current) return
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
    const rect = resizeZoneRect(current.original, current.handle, event.world)
    options.onResizePreview?.(null)
    if (commit && !zoneRectsEqual(current.original, rect)) {
      options.onUpdateRect(current.zoneId, rect)
    }
    releasePointer(current.target, current.pointerId)
  }

  return {
    onPointerDown(event) {
      if (isBlockedByPan(event)) return
      if (
        !options.isEditable() ||
        event.button !== 0 ||
        active !== null
      ) {
        callBase('onPointerDown', event)
        return
      }
      const mode = options.getMode()
      if (mode === 'create') {
        event.originalEvent?.preventDefault?.()
        const start = { x: event.world.x, y: event.world.y }
        const rect = normalizeZoneRect(start, start)
        const target = captureElement(event)
        active = {
          kind: 'create',
          pointerId: event.pointerId,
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
              zoneId: selected.id,
              handle,
              original,
              rect: original,
              moved: false,
              target,
            }
            capturePointer(target, event.pointerId)
            return
          }
        }
      }

      const hit = pickZoneAtPoint(zones, event.world)
      options.onSelectZone(hit?.id ?? null)
    },

    onPointerMove(event) {
      if (isBlockedByPan(event)) return
      const current = active
      if (!current) {
        callBase('onPointerMove', event)
        return
      }
      if (current.pointerId !== event.pointerId) return
      if (current.kind === 'create') {
        current.rect = normalizeZoneRect(current.start, event.world)
        options.onDraftChange?.(current.rect)
        return
      }
      const rect = resizeZoneRect(current.original, current.handle, event.world)
      current.rect = rect
      current.moved = current.moved || !zoneRectsEqual(current.original, rect)
      options.onResizePreview?.({ zoneId: current.zoneId, rect })
    },

    onPointerUp(event) {
      if (isBlockedByPan(event)) return
      const current = active
      if (!current) {
        callBase('onPointerUp', event)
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
        callBase('onPointerCancel', event)
        return
      }
      if (current.pointerId !== event.pointerId) return
      finishActive(event, false)
    },
  }
}
