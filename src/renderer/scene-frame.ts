import type { CameraState, CanvasViewport } from './camera'
import { normalizeViewport } from './camera'
import type { RgbaColor } from './tokens'

export interface LocalBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export interface GridLineCoordinates {
  start: number
  count: number
}

/**
 * Видимая область сцены в локальных координатах: начало координат
 * совпадает с центром камеры, поэтому значения остаются небольшими
 * даже при больших мировых координатах и масштабе.
 */
export function viewportLocalBounds(
  camera: CameraState,
  viewport: CanvasViewport,
): LocalBounds | null {
  const view = normalizeViewport(viewport)
  if (view.cssWidth <= 0 || view.cssHeight <= 0) return null
  if (!(camera.zoom > 0) || !Number.isFinite(camera.zoom)) return null
  const halfWidth = view.cssWidth / (2 * camera.zoom)
  const halfHeight = view.cssHeight / (2 * camera.zoom)
  if (!Number.isFinite(halfWidth) || !Number.isFinite(halfHeight)) return null
  return {
    minX: -halfWidth,
    maxX: halfWidth,
    minY: -halfHeight,
    maxY: halfHeight,
  }
}

export function expandBounds(bounds: LocalBounds, margin: number): LocalBounds {
  if (!Number.isFinite(margin) || margin <= 0) return bounds
  return {
    minX: bounds.minX - margin,
    maxX: bounds.maxX + margin,
    minY: bounds.minY - margin,
    maxY: bounds.maxY + margin,
  }
}

export function intersectBounds(
  first: LocalBounds,
  second: LocalBounds,
): LocalBounds | null {
  const minX = Math.max(first.minX, second.minX)
  const maxX = Math.min(first.maxX, second.maxX)
  const minY = Math.max(first.minY, second.minY)
  const maxY = Math.min(first.maxY, second.maxY)
  if (minX > maxX || minY > maxY) return null
  return { minX, maxX, minY, maxY }
}

export function boundsIntersect(first: LocalBounds, second: LocalBounds): boolean {
  return (
    first.minX <= second.maxX &&
    first.maxX >= second.minX &&
    first.minY <= second.maxY &&
    first.maxY >= second.minY
  )
}

/**
 * Координаты линий сетки с глобальным шагом step, переведённые в
 * локальную систему с началом origin. Вычисление через ближайший к
 * origin узел избегает больших промежуточных значений.
 */
export function gridLineCoordinates(
  minLocal: number,
  maxLocal: number,
  origin: number,
  step: number,
  maxLines: number,
): GridLineCoordinates {
  if (
    !Number.isFinite(minLocal) ||
    !Number.isFinite(maxLocal) ||
    !Number.isFinite(origin) ||
    !Number.isFinite(step) ||
    !(step > 0) ||
    !(maxLocal >= minLocal) ||
    !Number.isFinite(maxLines) ||
    maxLines <= 0
  ) {
    return { start: 0, count: 0 }
  }

  const anchorIndex = Math.round(origin / step)
  const anchorLocal = anchorIndex * step - origin
  const relativeFirst = Math.ceil((minLocal - anchorLocal) / step - 1e-9)
  const start = anchorLocal + relativeFirst * step
  if (!Number.isFinite(start)) return { start: 0, count: 0 }

  const rawCount = Math.floor((maxLocal - start) / step + 1e-9) + 1
  if (!Number.isFinite(rawCount) || rawCount <= 0) return { start, count: 0 }

  return {
    start,
    count: Math.min(Math.floor(maxLines), Math.floor(rawCount)),
  }
}

export function withAlpha(
  color: RgbaColor,
  alphaMultiplier: number,
): { color: number; alpha: number } {
  const alpha = Math.max(0, Math.min(1, color.a * alphaMultiplier))
  return {
    color: ((color.r & 0xff) << 16) | ((color.g & 0xff) << 8) | (color.b & 0xff),
    alpha,
  }
}
