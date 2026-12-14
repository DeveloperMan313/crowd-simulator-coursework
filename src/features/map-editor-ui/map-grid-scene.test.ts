import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MapEntity } from '@/models/map'
import { MapScene } from '@/renderer/map-scene'
import { CANVAS_TOKENS, type CanvasPalette } from '@/renderer/tokens'

const mockState = vi.hoisted(() => ({
  instances: [] as Array<{ calls: Array<{ method: string; args: unknown[] }> }>,
}))

vi.mock('pixi.js', () => {
  class MockGraphics {
    calls: Array<{ method: string; args: unknown[] }> = []

    constructor() {
      mockState.instances.push(this as unknown as { calls: Array<{ method: string; args: unknown[] }> })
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
    addChild(): void {}
    destroy(): void {}
  }

  return { Container: MockContainer, Graphics: MockGraphics }
})

const palette = Object.fromEntries(
  CANVAS_TOKENS.map((token) => [token, { r: 128, g: 128, b: 128, a: 1 }]),
) as CanvasPalette

const testMap: MapEntity = {
  id: 'grid-map',
  name: 'Grid',
  bounds: { x: 3, y: 2, width: 100, height: 100 },
  obstacles: [],
  points: [],
}
const camera = { center: { x: 50, y: 50 }, zoom: 8 }
const viewport = { cssWidth: 800, cssHeight: 600, dpr: 1 }

function gridVerticalWorldXs(calls: Array<{ method: string; args: unknown[] }>, centerX: number): number[] {
  const xs: number[] = []
  for (let index = 0; index < calls.length; index += 1) {
    const call = calls[index]!
    if (call.method !== 'moveTo') continue
    const next = calls[index + 1]
    if (!next || next.method !== 'lineTo') continue
    const [x1, y1] = call.args as [number, number]
    const [x2, y2] = next.args as [number, number]
    if (x1 === x2 && y1 !== y2) xs.push(x1 + centerX)
  }
  return xs
}

beforeEach(() => {
  mockState.instances.length = 0
})

describe('сетка MapScene по шагу и origin редактора', () => {
  it('рисует линии через шаг привязки от origin карты и перерисовывает при смене шага', () => {
    const scene = new MapScene()
    const grid = mockState.instances[0]!
    scene.render(testMap, camera, viewport, palette, {
      stepMeters: 7,
      originX: 3,
      originY: 2,
    })
    const xs = gridVerticalWorldXs(grid.calls, camera.center.x)
    expect(xs.length).toBeGreaterThan(10)
    for (const worldX of xs) {
      const steps = (worldX - 3) / 7
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6)
    }

    grid.calls.length = 0
    scene.render(testMap, camera, viewport, palette, {
      stepMeters: 14,
      originX: 3,
      originY: 2,
    })
    const nextXs = gridVerticalWorldXs(grid.calls, camera.center.x)
    expect(nextXs.length).toBeGreaterThan(0)
    expect(nextXs.length).toBeLessThan(xs.length)
    for (const worldX of nextXs) {
      const steps = (worldX - 3) / 14
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6)
    }
  })
})
