import type { Vec2 } from '@/models/common'
import { DEFAULT_GRID_STEP_METERS, DEFAULT_HIT_TOLERANCE_PIXELS } from './types'

/** Допустимый шаг сетки: конечное положительное число, иначе значение по умолчанию. */
export function normalizeGridStep(stepMeters: number): number {
  return Number.isFinite(stepMeters) && stepMeters > 0
    ? stepMeters
    : DEFAULT_GRID_STEP_METERS
}

/** Привязка включается чекбоксом и временно отключается удержанием Shift. */
export function shouldSnapToGrid(snapEnabled: boolean, shiftKey = false): boolean {
  return snapEnabled && !shiftKey
}

/**
 * Привязывает мировую точку к сетке с заданным шагом и началом координат.
 * Шаг не зависит от масштаба камеры.
 */
export function snapPointToGrid(
  point: Vec2,
  stepMeters: number = DEFAULT_GRID_STEP_METERS,
  origin: Vec2 = { x: 0, y: 0 },
): Vec2 {
  const step = normalizeGridStep(stepMeters)
  const originX = Number.isFinite(origin.x) ? origin.x : 0
  const originY = Number.isFinite(origin.y) ? origin.y : 0
  const snapX = originX + Math.round((point.x - originX) / step) * step
  const snapY = originY + Math.round((point.y - originY) / step) * step
  return {
    x: Object.is(snapX, -0) ? 0 : snapX,
    y: Object.is(snapY, -0) ? 0 : snapY,
  }
}

/** Радиус попадания в мировых метрах для текущего масштаба камеры. */
export function hitToleranceMeters(
  zoom: number,
  pixels: number = DEFAULT_HIT_TOLERANCE_PIXELS,
): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const safePixels = Number.isFinite(pixels) && pixels >= 0 ? pixels : DEFAULT_HIT_TOLERANCE_PIXELS
  return safePixels / safeZoom
}

/** Минимальный шаг линий сетки на экране, CSS-пиксели. */
export const MIN_VISIBLE_GRID_PIXELS = 8

function niceMultipleAtLeast(required: number): number {
  if (!Number.isFinite(required) || required <= 1) return 1
  let magnitude = 1
  while (magnitude * 10 < required) {
    magnitude *= 10
  }
  for (;;) {
    for (const factor of [1, 2, 5]) {
      const candidate = factor * magnitude
      if (candidate >= required) return candidate
    }
    magnitude *= 10
  }
}

/**
 * Шаг видимой сетки: кратен шагу привязки и прореживается только при
 * слишком плотном отображении, сохраняя узлы привязки на каждой линии.
 */
export function visibleGridStepMeters(
  stepMeters: number,
  zoom: number,
  minPixels: number = MIN_VISIBLE_GRID_PIXELS,
): number {
  const step = normalizeGridStep(stepMeters)
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const safeMin = Number.isFinite(minPixels) && minPixels > 0 ? minPixels : MIN_VISIBLE_GRID_PIXELS
  const pixelsPerStep = step * safeZoom
  if (!Number.isFinite(pixelsPerStep) || pixelsPerStep <= 0) return step
  if (pixelsPerStep >= safeMin) return step
  const required = Math.ceil(safeMin / pixelsPerStep - 1e-9)
  return step * niceMultipleAtLeast(required)
}

/** Целевая мировая точка предпросмотра с учётом привязки и временного Shift. */
export function previewPointOnGrid(
  point: Vec2,
  options: {
    snapEnabled: boolean
    shiftKey?: boolean
    stepMeters: number
    origin?: Vec2
  },
): Vec2 {
  if (!shouldSnapToGrid(options.snapEnabled, options.shiftKey ?? false)) {
    return { x: point.x, y: point.y }
  }
  return snapPointToGrid(point, options.stepMeters, options.origin)
}
