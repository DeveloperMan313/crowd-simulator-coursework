import type { Vec2 } from '@/models/common'
import type { MapBounds } from '@/models/map'

/** Ограничения масштаба по умолчанию: CSS-пикселей на метр. */
export const DEFAULT_MIN_ZOOM = 0.05
export const DEFAULT_MAX_ZOOM = 5000

/** Скорость перемещения камеры клавиатурой в CSS-пикселях в секунду. */
export const DEFAULT_KEYBOARD_PAN_SPEED = 600

/** Отступ при начальном кадрировании карты в CSS-пикселях. */
export const DEFAULT_FIT_PADDING = 32

/** Чувствительность колеса: множитель масштаба на один пиксель прокрутки. */
export const WHEEL_ZOOM_SENSITIVITY = 0.0015

export interface CameraState {
  /** Мировая точка, которая находится в центре области просмотра. */
  center: Vec2
  /** Масштаб: CSS-пикселей на метр. */
  zoom: number
}

export interface CameraLimits {
  minZoom: number
  maxZoom: number
}

/**
 * Единый контракт области просмотра для всех canvas.
 * Ширина и высота заданы в CSS-пикселях, dpr связывает CSS-пиксели с
 * физическими пикселями буфера canvas.
 */
export interface CanvasViewport {
  cssWidth: number
  cssHeight: number
  dpr: number
}

export const DEFAULT_CAMERA_LIMITS: CameraLimits = {
  minZoom: DEFAULT_MIN_ZOOM,
  maxZoom: DEFAULT_MAX_ZOOM,
}

export function normalizeDpr(dpr: number): number {
  return Number.isFinite(dpr) && dpr > 0 ? dpr : 1
}

export function normalizeViewport(viewport: CanvasViewport): CanvasViewport {
  return {
    cssWidth: Number.isFinite(viewport.cssWidth) ? Math.max(0, viewport.cssWidth) : 0,
    cssHeight: Number.isFinite(viewport.cssHeight) ? Math.max(0, viewport.cssHeight) : 0,
    dpr: normalizeDpr(viewport.dpr),
  }
}

export function clampZoom(zoom: number, limits: CameraLimits = DEFAULT_CAMERA_LIMITS): number {
  if (Number.isNaN(zoom) || zoom <= 0) return limits.minZoom
  return Math.min(limits.maxZoom, Math.max(limits.minZoom, zoom))
}

export function screensEqual(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y
}

export function camerasEqual(a: CameraState, b: CameraState): boolean {
  return a.zoom === b.zoom && screensEqual(a.center, b.center)
}

/**
 * Мировая точка (метры) → экранная точка (CSS-пиксели относительно
 * левого верхнего угла canvas). Ось Y направлена вниз, как на экране.
 */
export function worldToScreen(
  world: Vec2,
  camera: CameraState,
  viewport: CanvasViewport,
): Vec2 {
  const view = normalizeViewport(viewport)
  return {
    x: view.cssWidth / 2 + (world.x - camera.center.x) * camera.zoom,
    y: view.cssHeight / 2 + (world.y - camera.center.y) * camera.zoom,
  }
}

/** Экранная точка (CSS-пиксели) → мировая точка (метры). */
export function screenToWorld(
  screen: Vec2,
  camera: CameraState,
  viewport: CanvasViewport,
): Vec2 {
  const view = normalizeViewport(viewport)
  return {
    x: camera.center.x + (screen.x - view.cssWidth / 2) / camera.zoom,
    y: camera.center.y + (screen.y - view.cssHeight / 2) / camera.zoom,
  }
}

/** Экранная точка (CSS-пиксели) → физические пиксели буфера canvas. */
export function screenToDevicePixel(screen: Vec2, viewport: CanvasViewport): Vec2 {
  const dpr = normalizeDpr(viewport.dpr)
  return { x: screen.x * dpr, y: screen.y * dpr }
}

/** Физические пиксели буфера canvas → экранная точка (CSS-пиксели). */
export function devicePixelToScreen(devicePixel: Vec2, viewport: CanvasViewport): Vec2 {
  const dpr = normalizeDpr(viewport.dpr)
  return { x: devicePixel.x / dpr, y: devicePixel.y / dpr }
}

export function worldToDevicePixel(
  world: Vec2,
  camera: CameraState,
  viewport: CanvasViewport,
): Vec2 {
  return screenToDevicePixel(worldToScreen(world, camera, viewport), viewport)
}

export function devicePixelToWorld(
  devicePixel: Vec2,
  camera: CameraState,
  viewport: CanvasViewport,
): Vec2 {
  return screenToWorld(devicePixelToScreen(devicePixel, viewport), camera, viewport)
}

/**
 * Масштабирование колесом к точке экрана: мировая точка под курсором
 * остаётся под курсором после изменения масштаба.
 */
export function zoomAtScreenPoint(
  camera: CameraState,
  screenPoint: Vec2,
  factor: number,
  viewport: CanvasViewport,
  limits: CameraLimits = DEFAULT_CAMERA_LIMITS,
): CameraState {
  if (!Number.isFinite(factor) || factor <= 0) return camera
  const nextZoom = clampZoom(camera.zoom * factor, limits)
  if (nextZoom === camera.zoom) return camera

  const view = normalizeViewport(viewport)
  const worldAnchor = screenToWorld(screenPoint, camera, view)
  const offsetX = screenPoint.x - view.cssWidth / 2
  const offsetY = screenPoint.y - view.cssHeight / 2

  return {
    zoom: nextZoom,
    center: {
      x: worldAnchor.x - offsetX / nextZoom,
      y: worldAnchor.y - offsetY / nextZoom,
    },
  }
}

/** Сдвиг камеры при перетаскивании содержимого на delta CSS-пикселей. */
export function panCameraByScreenDelta(
  camera: CameraState,
  deltaX: number,
  deltaY: number,
): CameraState {
  return {
    zoom: camera.zoom,
    center: {
      x: camera.center.x - deltaX / camera.zoom,
      y: camera.center.y - deltaY / camera.zoom,
    },
  }
}

export function panCameraByWorldDelta(
  camera: CameraState,
  deltaX: number,
  deltaY: number,
): CameraState {
  return {
    zoom: camera.zoom,
    center: {
      x: camera.center.x + deltaX,
      y: camera.center.y + deltaY,
    },
  }
}

export interface PanInput {
  up: boolean
  down: boolean
  left: boolean
  right: boolean
}

/**
 * Перемещение камеры клавиатурой за интервал времени. Скорость задана в
 * CSS-пикселях в секунду и не зависит от масштаба; диагональ нормируется.
 */
export function stepCameraFromInput(
  camera: CameraState,
  input: PanInput,
  deltaSeconds: number,
  speedCssPxPerSecond: number = DEFAULT_KEYBOARD_PAN_SPEED,
): CameraState {
  const dx = (input.right ? 1 : 0) - (input.left ? 1 : 0)
  const dy = (input.down ? 1 : 0) - (input.up ? 1 : 0)
  if ((dx === 0 && dy === 0) || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) {
    return camera
  }

  const length = Math.hypot(dx, dy)
  const distance = speedCssPxPerSecond * deltaSeconds
  const worldDeltaX = (dx / length) * (distance / camera.zoom)
  const worldDeltaY = (dy / length) * (distance / camera.zoom)
  return panCameraByWorldDelta(camera, worldDeltaX, worldDeltaY)
}

/** Начальное кадрирование: карта целиком помещается в область просмотра. */
export function fitBounds(
  bounds: MapBounds,
  viewport: CanvasViewport,
  padding: number = DEFAULT_FIT_PADDING,
  limits: CameraLimits = DEFAULT_CAMERA_LIMITS,
): CameraState {
  const view = normalizeViewport(viewport)
  const safePadding = Number.isFinite(padding) ? Math.max(0, padding) : 0
  const availableWidth = Math.max(1, view.cssWidth - safePadding * 2)
  const availableHeight = Math.max(1, view.cssHeight - safePadding * 2)
  const rawZoom = Math.min(availableWidth / bounds.width, availableHeight / bounds.height)
  return {
    center: {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
    },
    zoom: clampZoom(rawZoom, limits),
  }
}

/** Нормализация deltaY колеса к CSS-пикселям с учётом deltaMode. */
export function normalizeWheelDelta(
  event: Pick<WheelEvent, 'deltaY' | 'deltaMode'>,
  viewport: CanvasViewport,
): number {
  const view = normalizeViewport(viewport)
  if (event.deltaMode === 1) return event.deltaY * 16
  if (event.deltaMode === 2) return event.deltaY * Math.max(1, view.cssHeight)
  return event.deltaY
}

export function wheelZoomFactor(deltaY: number): number {
  return Math.exp(-deltaY * WHEEL_ZOOM_SENSITIVITY)
}
