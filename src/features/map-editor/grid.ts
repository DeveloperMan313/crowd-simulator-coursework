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
