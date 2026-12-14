import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MapEntity } from '@/models/map'
import { MapScene, chooseGridStep } from './map-scene'
import { CANVAS_TOKENS, type CanvasPalette, type RgbaColor } from './tokens'

interface MockCall {
  method: string
  args: unknown[]
}

const mockState = vi.hoisted(() => ({
  instances: [] as Array<{ calls: MockCall[] }>,
}))

vi.mock('pixi.js', () => {
  class MockGraphics {
    calls: MockCall[] = []

    constructor() {
      mockState.instances.push(this as unknown as { calls: MockCall[] })
    }

    private record(method: string, args: unknown[]): this {
      this.calls.push({ method, args })
      return this
    }

    clear(): this {
      return this.record('clear', [])
    }
    moveTo(x: number, y: number): this {
      return this.record('moveTo', [x, y])
    }
    lineTo(x: number, y: number): this {
      return this.record('lineTo', [x, y])
    }
    stroke(style: unknown): this {
      return this.record('stroke', [style])
    }
    rect(x: number, y: number, width: number, height: number): this {
      return this.record('rect', [x, y, width, height])
    }
    poly(points: number[], close?: boolean): this {
      return this.record('poly', [points, close])
    }
    fill(style: unknown): this {
      return this.record('fill', [style])
    }
    circle(x: number, y: number, radius: number): this {
      return this.record('circle', [x, y, radius])
    }
  }

  class MockContainer {
    position = { set: vi.fn() }
    scale = { set: vi.fn() }
    children: unknown[] = []

    addChild(...children: unknown[]): void {
      this.children.push(...children)
    }

    destroy(): void {}
  }

  return { Container: MockContainer, Graphics: MockGraphics }
})

function makePalette(overrides: Partial<CanvasPalette> = {}): CanvasPalette {
  const base = Object.fromEntries(
    CANVAS_TOKENS.map((token) => [token, { r: 128, g: 128, b: 128, a: 1 }]),
  ) as Record<keyof CanvasPalette, RgbaColor>
  return { ...base, ...overrides }
}

function createScene() {
  mockState.instances.length = 0
  const scene = new MapScene()
  const [grid, boundary, obstacles, points] = mockState.instances
  if (!grid || !boundary || !obstacles || !points) {
    throw new Error('Не созданы Graphics сцены')
  }
  return { scene, grid, boundary, obstacles, points }
}

function makeRectObstacle(id: string, centerX: number, centerY: number, halfSize: number) {
  return {
    id,
    name: id,
    closed: true,
    vertices: [
      { x: centerX - halfSize, y: centerY - halfSize },
      { x: centerX + halfSize, y: centerY - halfSize },
      { x: centerX + halfSize, y: centerY + halfSize },
      { x: centerX - halfSize, y: centerY + halfSize },
    ],
  }
}

function makeMap(originX: number, originY: number, obstacles: MapEntity['obstacles'] = []): MapEntity {
  return {
    id: 'map-test',
    name: 'Test',
    bounds: { x: originX, y: originY, width: 100, height: 100 },
    obstacles,
    points: [
      {
        id: 'point-center',
        name: 'Center',
        position: { x: originX + 50, y: originY + 50 },
        room: { capacity: 500, throughput: 2 },
      },
    ],
  }
}

function gridVerticalX(calls: readonly MockCall[]): number[] {
  const xs: number[] = []
  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index]!
    if (call.method !== 'moveTo') continue
    const next = calls[index + 1]
    if (!next || next.method !== 'lineTo') continue
    const [x1, y1] = call.args as [number, number]
    const [x2, y2] = next.args as [number, number]
    if (x1 === x2 && y1 !== y2) xs.push(x1)
  }
  return xs
}

beforeEach(() => {
  mockState.instances.length = 0
})

describe('рендер MapScene в локальных координатах', () => {
  it('сохраняет сетку и видимое препятствие при масштабе 5000 и смещении 1e6', () => {
    const origin = 1_000_000
    const cameraOffsetX = 50.063
    const cameraOffsetY = 50.071
    const viewport = { cssWidth: 2191, cssHeight: 878, dpr: 1 }
    const targetX = origin + cameraOffsetX
    const targetY = origin + cameraOffsetY

    const obstacles = [makeRectObstacle('target', targetX, targetY, 0.008)]
    for (let index = 0; index < 101; index += 1) {
      const x = origin + 3 + (index % 20) * 2
      const y = origin + 3 + Math.floor(index / 20) * 2
      obstacles.push(makeRectObstacle(`far-${index}`, x + 0.5, y + 0.5, 0.5))
    }

    const palette = makePalette()
    const viewCamera = {
      center: { x: targetX, y: targetY },
      zoom: 5000,
    }
    const testMap = makeMap(origin, origin, obstacles)
    testMap.points.push({
      id: 'point-far',
      name: 'Far',
      position: { x: origin + 5, y: origin + 5 },
      room: { capacity: 500, throughput: 2 },
    })
    const { scene, grid, obstacles: obstacleGraphics, points } = createScene()
    scene.render(testMap, viewCamera, viewport, palette)

    expect(chooseGridStep(5000)).toBe(0.01)
    const verticalLines = gridVerticalX(grid.calls)
    expect(verticalLines.length).toBeGreaterThanOrEqual(40)
    expect(verticalLines.length).toBeLessThanOrEqual(48)
    for (const x of verticalLines) {
      expect(Number.isFinite(x)).toBe(true)
      expect(Math.abs(x)).toBeLessThanOrEqual(viewport.cssWidth / (2 * 5000) + 1e-6)
    }
    for (const call of grid.calls) {
      if (call.method !== 'moveTo' && call.method !== 'lineTo') continue
      const [x, y] = call.args as [number, number]
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true)
      expect(Math.abs(x)).toBeLessThan(1)
      expect(Math.abs(y)).toBeLessThan(1)
    }

    // Дальние 101 препятствие и точка вне кадра отсеяны; цель нарисована локально.
    const polyCalls = obstacleGraphics.calls.filter((call) => call.method === 'poly')
    expect(polyCalls.length).toBeGreaterThan(0)
    expect(polyCalls.length).toBeLessThanOrEqual(3)
    for (const call of polyCalls) {
      const pointsFlat = call.args[0] as number[]
      expect(pointsFlat.length % 2).toBe(0)
      for (const coordinate of pointsFlat) {
        expect(Number.isFinite(coordinate)).toBe(true)
        expect(Math.abs(coordinate)).toBeLessThan(0.1)
      }
    }

    // Видимая точка нарисована локально, дальняя отсеяна.
    const circleCalls = points.calls.filter((call) => call.method === 'circle')
    expect(circleCalls).toHaveLength(1)
    const [pointX, pointY] = circleCalls[0]!.args as [number, number, number]
    expect(Math.abs(pointX)).toBeLessThan(0.1)
    expect(Math.abs(pointY)).toBeLessThan(0.1)
  })

  it('даёт одинаковую локальную сетку при нулевом и большом смещённом начале', () => {
    const viewport = { cssWidth: 2191, cssHeight: 878, dpr: 1 }
    const palette = makePalette()
    const localCamera = { center: { x: 50.063, y: 50.071 }, zoom: 5000 }

    const base = createScene()
    base.scene.render(makeMap(0, 0), localCamera, viewport, palette)
    const baseVertical = gridVerticalX(base.grid.calls)
    const baseHorizontalY = base.grid.calls
      .filter((call) => call.method === 'moveTo')
      .map((call) => call.args as [number, number])
      .filter(([x]) => Math.abs(x - (-viewport.cssWidth / (2 * 5000))) < 1e-9)
      .map(([, y]) => y)

    const offset = 1_000_000
    const shifted = createScene()
    shifted.scene.render(
      makeMap(offset, offset),
      {
        center: { x: localCamera.center.x + offset, y: localCamera.center.y + offset },
        zoom: 5000,
      },
      viewport,
      palette,
    )
    const shiftedVertical = gridVerticalX(shifted.grid.calls)
    const shiftedHorizontalY = shifted.grid.calls
      .filter((call) => call.method === 'moveTo')
      .map((call) => call.args as [number, number])
      .filter(([x]) => Math.abs(x - (-viewport.cssWidth / (2 * 5000))) < 1e-9)
      .map(([, y]) => y)

    expect(shiftedVertical).toHaveLength(baseVertical.length)
    shiftedVertical.forEach((value, index) => {
      expect(value).toBeCloseTo(baseVertical[index]!, 8)
    })
    expect(shiftedHorizontalY).toHaveLength(baseHorizontalY.length)
    shiftedHorizontalY.forEach((value, index) => {
      expect(value).toBeCloseTo(baseHorizontalY[index]!, 8)
    })
  })

  it('соблюдает альфу CSS-токена selection, включая полностью прозрачную обводку', () => {
    const camera = { center: { x: 50, y: 50 }, zoom: 2 }
    const viewport = { cssWidth: 800, cssHeight: 600, dpr: 1 }
    const map = makeMap(0, 0)

    const transparent = createScene()
    transparent.scene.render(
      map,
      camera,
      viewport,
      makePalette({
        point: { r: 255, g: 255, b: 255, a: 1 },
        selection: { r: 255, g: 0, b: 0, a: 0 },
      }),
    )
    expect(transparent.points.calls.some((call) => call.method === 'fill')).toBe(true)
    expect(transparent.points.calls.some((call) => call.method === 'stroke')).toBe(false)

    const translucent = createScene()
    translucent.scene.render(
      map,
      camera,
      viewport,
      makePalette({
        point: { r: 255, g: 255, b: 255, a: 1 },
        selection: { r: 255, g: 0, b: 0, a: 0.5 },
      }),
    )
    const strokeCall = translucent.points.calls.find((call) => call.method === 'stroke')
    expect(strokeCall).toBeDefined()
    const style = strokeCall!.args[0] as { color: number; alpha: number }
    expect(style.color).toBe(0xff0000)
    expect(style.alpha).toBeCloseTo(0.45, 12)
  })
})
