import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CAMERA_LIMITS,
  clampZoom,
  devicePixelToScreen,
  devicePixelToWorld,
  fitBounds,
  normalizeWheelDelta,
  panCameraByScreenDelta,
  screenToDevicePixel,
  screenToWorld,
  stepCameraFromInput,
  wheelZoomFactor,
  worldToDevicePixel,
  worldToScreen,
  zoomAtScreenPoint,
  type CameraState,
  type CanvasViewport,
} from './camera'

const viewport: CanvasViewport = { cssWidth: 800, cssHeight: 600, dpr: 2 }

describe('контракт преобразований world ↔ screen', () => {
  it('возвращает исходную мировую точку после прямого и обратного преобразования', () => {
    const cameras: CameraState[] = [
      { center: { x: 0, y: 0 }, zoom: 1 },
      { center: { x: 42.5, y: -17.25 }, zoom: 3.75 },
      { center: { x: -1000, y: 2500 }, zoom: 0.125 },
    ]
    const viewports: CanvasViewport[] = [
      viewport,
      { cssWidth: 1024, cssHeight: 768, dpr: 1 },
      { cssWidth: 333.5, cssHeight: 177.25, dpr: 1.5 },
    ]
    const points = [
      { x: 0, y: 0 },
      { x: 12.3456789, y: -98.7654321 },
      { x: 1e5, y: 1e-5 },
    ]

    for (const camera of cameras) {
      for (const view of viewports) {
        for (const point of points) {
          const screen = worldToScreen(point, camera, view)
          const back = screenToWorld(screen, camera, view)
          expect(back.x).toBeCloseTo(point.x, 9)
          expect(back.y).toBeCloseTo(point.y, 9)
        }
      }
    }
  })

  it('учитывает DPR при переходе к физическим пикселям буфера', () => {
    const camera: CameraState = { center: { x: 10, y: 20 }, zoom: 4 }
    const point = { x: 13.5, y: 17.25 }
    const screen = worldToScreen(point, camera, viewport)
    const device = worldToDevicePixel(point, camera, viewport)

    expect(device.x).toBeCloseTo(screen.x * 2, 12)
    expect(device.y).toBeCloseTo(screen.y * 2, 12)

    const roundTrip = devicePixelToWorld(device, camera, viewport)
    expect(roundTrip.x).toBeCloseTo(point.x, 9)
    expect(roundTrip.y).toBeCloseTo(point.y, 9)

    const fractional: CanvasViewport = { cssWidth: 800, cssHeight: 600, dpr: 1.5 }
    const cssPoint = { x: 123.4, y: 45.6 }
    const physical = screenToDevicePixel(cssPoint, fractional)
    const cssBack = devicePixelToScreen(physical, fractional)
    expect(cssBack.x).toBeCloseTo(cssPoint.x, 12)
    expect(cssBack.y).toBeCloseTo(cssPoint.y, 12)
  })

  it('сохраняет обратимость после сдвига, масштабирования и изменения размера', () => {
    const point = { x: 37.25, y: 81.75 }
    let camera: CameraState = { center: { x: 50, y: 50 }, zoom: 2 }
    let view: CanvasViewport = { cssWidth: 800, cssHeight: 600, dpr: 1 }

    camera = panCameraByScreenDelta(camera, 120, -45)
    camera = zoomAtScreenPoint(camera, { x: 610, y: 130 }, 1.8, view)
    view = { cssWidth: 640, cssHeight: 960, dpr: 2 }
    camera = zoomAtScreenPoint(camera, { x: 320, y: 480 }, 0.6, view)

    const screen = worldToScreen(point, camera, view)
    const back = screenToWorld(screen, camera, view)
    expect(back.x).toBeCloseTo(point.x, 9)
    expect(back.y).toBeCloseTo(point.y, 9)
  })

  it('при масштабировании колесом точка под курсором остаётся под курсором', () => {
    const camera: CameraState = { center: { x: 10, y: -5 }, zoom: 3 }
    const cursor = { x: 137, y: 421 }
    const worldBefore = screenToWorld(cursor, camera, viewport)
    const zoomedIn = zoomAtScreenPoint(camera, cursor, 1.75, viewport)

    expect(zoomedIn.zoom).toBeCloseTo(3 * 1.75, 12)
    const worldAfter = screenToWorld(cursor, zoomedIn, viewport)
    expect(worldAfter.x).toBeCloseTo(worldBefore.x, 9)
    expect(worldAfter.y).toBeCloseTo(worldBefore.y, 9)
    expect(worldToScreen(worldBefore, zoomedIn, viewport).x).toBeCloseTo(cursor.x, 9)
    expect(worldToScreen(worldBefore, zoomedIn, viewport).y).toBeCloseTo(cursor.y, 9)

    const zoomedOut = zoomAtScreenPoint(zoomedIn, cursor, 0.25, viewport)
    const worldAfterOut = screenToWorld(cursor, zoomedOut, viewport)
    expect(worldAfterOut.x).toBeCloseTo(worldBefore.x, 9)
    expect(worldAfterOut.y).toBeCloseTo(worldBefore.y, 9)
  })

  it('ограничивает масштаб заданными пределами и игнорирует некорректный множитель', () => {
    const camera: CameraState = { center: { x: 0, y: 0 }, zoom: 1 }
    const maxed = zoomAtScreenPoint(camera, { x: 400, y: 300 }, 1e9, viewport)
    expect(maxed.zoom).toBe(DEFAULT_CAMERA_LIMITS.maxZoom)

    const minned = zoomAtScreenPoint(camera, { x: 400, y: 300 }, 1e-9, viewport)
    expect(minned.zoom).toBe(DEFAULT_CAMERA_LIMITS.minZoom)

    expect(zoomAtScreenPoint(camera, { x: 10, y: 10 }, 0, viewport)).toBe(camera)
    expect(zoomAtScreenPoint(camera, { x: 10, y: 10 }, Number.NaN, viewport)).toBe(camera)
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(DEFAULT_CAMERA_LIMITS.maxZoom)
  })

  it('перемещает содержимое вместе с указателем при панораме', () => {
    const camera: CameraState = { center: { x: 25, y: 35 }, zoom: 2 }
    const worldPoint = { x: 25, y: 35 }
    const screenBefore = worldToScreen(worldPoint, camera, viewport)
    const panned = panCameraByScreenDelta(camera, 40, -30)
    const screenAfter = worldToScreen(worldPoint, panned, viewport)

    expect(screenAfter.x - screenBefore.x).toBeCloseTo(40, 9)
    expect(screenAfter.y - screenBefore.y).toBeCloseTo(-30, 9)
  })

  it('нормирует скорость диагонального движения и переводит её через масштаб', () => {
    const camera: CameraState = { center: { x: 0, y: 0 }, zoom: 4 }
    const movedRight = stepCameraFromInput(
      camera,
      { up: false, down: false, left: false, right: true },
      0.5,
      200,
    )
    expect(movedRight.center.x).toBeCloseTo(25, 12)
    expect(movedRight.center.y).toBe(0)

    const movedUp = stepCameraFromInput(
      camera,
      { up: true, down: false, left: false, right: false },
      0.5,
      200,
    )
    expect(movedUp.center.y).toBeCloseTo(-25, 12)

    const diagonal = stepCameraFromInput(
      camera,
      { up: false, down: true, left: false, right: true },
      0.5,
      200,
    )
    expect(diagonal.center.x).toBeCloseTo(diagonal.center.y, 12)
    expect(Math.hypot(diagonal.center.x, diagonal.center.y)).toBeCloseTo(25, 12)
    expect(stepCameraFromInput(camera, { up: true, down: true, left: true, right: true }, 1)).toBe(camera)
  })

  it('кадрирует границы карты с отступом и центрирует их', () => {
    const bounds = { x: 10, y: 20, width: 100, height: 50 }
    const fitted = fitBounds(bounds, { cssWidth: 800, cssHeight: 600, dpr: 2 }, 40)
    expect(fitted.center).toEqual({ x: 60, y: 45 })
    expect(fitted.zoom).toBeCloseTo(Math.min((800 - 80) / 100, (600 - 80) / 50), 12)

    const screenTopLeft = worldToScreen({ x: 10, y: 20 }, fitted, viewport)
    const screenBottomRight = worldToScreen({ x: 110, y: 70 }, fitted, viewport)
    expect(screenTopLeft.x).toBeGreaterThanOrEqual(0)
    expect(screenTopLeft.y).toBeGreaterThanOrEqual(0)
    expect(screenBottomRight.x).toBeLessThanOrEqual(viewport.cssWidth)
    expect(screenBottomRight.y).toBeLessThanOrEqual(viewport.cssHeight)
  })

  it('нормализует колесо и определяет направление масштаба', () => {
    expect(normalizeWheelDelta({ deltaY: 120, deltaMode: 0 }, viewport)).toBe(120)
    expect(normalizeWheelDelta({ deltaY: 3, deltaMode: 1 }, viewport)).toBe(48)
    expect(normalizeWheelDelta({ deltaY: 2, deltaMode: 2 }, viewport)).toBe(1200)

    expect(wheelZoomFactor(-100)).toBeGreaterThan(1)
    expect(wheelZoomFactor(100)).toBeLessThan(1)
    expect(wheelZoomFactor(0)).toBe(1)
  })
})
