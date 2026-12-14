import { Graphics } from 'pixi.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FlowFieldView } from '@/engine/flow-field-view'
import type { MapCanvasLayerContext, MapCanvasLayerRenderContext } from '../map-canvas'
import { createFlowFieldLayer, type FlowFieldLayer } from '.'
import { CANVAS_TOKENS, type CanvasPalette } from '../tokens'

const palette = Object.fromEntries(
  CANVAS_TOKENS.map((token) => [token, { r: 0, g: 0, b: 0, a: 1 }]),
) as CanvasPalette

const layers: FlowFieldLayer[] = []

function createLayer() {
  // Слой использует только передаваемую в render камеру, без Application/WebGL.
  const layer = createFlowFieldLayer({} as MapCanvasLayerContext)
  layers.push(layer)
  const paths = layer.view.children.map((path) => path as Graphics)
  const moves = paths.map((path) => vi.spyOn(path, 'moveTo'))
  const lines = paths.map((path) => vi.spyOn(path, 'lineTo'))
  const clears = paths.map((path) => vi.spyOn(path, 'clear'))
  return { layer, paths, moves, lines, clears }
}

function field(directions: number[], overrides: Partial<FlowFieldView> = {}): FlowFieldView {
  return {
    pointId: 'target',
    originX: 100,
    originY: -10,
    columns: directions.length,
    rows: 1,
    cellSizeM: 1,
    directions: Uint8Array.from(directions),
    ...overrides,
  }
}

function frame(zoom = 20, x = 105, y = -9.5): MapCanvasLayerRenderContext {
  return {
    camera: { center: { x, y }, zoom },
    viewport: { cssWidth: 240, cssHeight: 120, dpr: 1 },
    palette,
    map: null,
    deltaSeconds: 0,
  }
}

afterEach(() => {
  for (const layer of layers.splice(0)) layer.destroy()
  document.body.style.removeProperty('--canvas-flow-e')
})

describe('слой поля потоков', () => {
  it('показывает восемь направлений движка из центров ячеек и пропускает NONE, GOAL и неизвестный байт', () => {
    const { layer, moves, lines } = createLayer()
    layer.setField(field([1, 2, 3, 4, 5, 6, 7, 8, 0, 9, 255]))
    layer.render(frame())

    expect(layer.view.eventMode).toBe('none')
    expect(layer.view.position.x).toBe(120)
    expect(layer.view.position.y).toBe(60)
    const offsets = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]
    for (const [direction, [dx, dy]] of offsets.entries()) {
      const start = moves[direction]!.mock.calls[0]!
      const [x, y] = start
      expect(start).toEqual([-90 + direction * 20, 0])
      expect(moves[direction]).toHaveBeenCalledTimes(2)
      expect(lines[direction]).toHaveBeenCalledTimes(3)
      const [tipX, tipY] = lines[direction]!.mock.calls[0]!
      const length = Math.hypot(dx!, dy!)
      expect(tipX - x).toBeCloseTo((13 * dx!) / length)
      expect(tipY - y).toBeCloseTo((13 * dy!) / length)
      expect(lines[direction]!.mock.calls[1]).toEqual([tipX, tipY])
      const [head1X, head1Y] = moves[direction]!.mock.calls[1]!
      const [head2X, head2Y] = lines[direction]!.mock.calls[2]!
      expect(Math.hypot(head1X - head2X, head1Y - head2Y)).toBeCloseTo(6.5)
    }
  })

  it('прореживает по осям мировой сетки, не перебирая ячейки вне окна', () => {
    const { layer, moves } = createLayer()
    const readDirection = vi.fn((index: number) => index >= 0 && index < 100 * 100 ? 1 : undefined)
    const directions = new Proxy(new Uint8Array(100 * 100), {
      get: (_, key) => typeof key === 'string' ? readDirection(Number(key)) : undefined,
    })
    layer.setField(field([], { directions, columns: 100, rows: 100 }))
    const context: MapCanvasLayerRenderContext = {
      ...frame(4, 120, 10),
      viewport: { cssWidth: 70, cssHeight: 70, dpr: 1 },
    }
    layer.render(context)
    const starts = () => moves[0]!.mock.calls.filter((_, index) => index % 2 === 0)
    // шаг 8 ячеек: центры столбцов и строк 16 и 24 видны, 8 и 32 — нет.
    expect(starts()).toEqual([[-14, -14], [18, -14], [-14, 18], [18, 18]])
    expect(readDirection.mock.calls.flat()).toEqual([1616, 1624, 2416, 2424])

    moves[0]!.mockClear()
    layer.render({ ...context, camera: { ...context.camera, center: { x: 121, y: 9 } } })
    expect(starts()).toEqual([[-18, -10], [14, -10], [-18, 22], [14, 22]])
  })

  it('обновляет отложенное поле при следующем render, не перестраивает неизменное поле и очищает при отключении', () => {
    const { layer, paths, clears } = createLayer()
    const initial = field([1])
    const context = frame()
    layer.setField(initial)
    expect(layer.view.visible).toBe(false)
    layer.render(context)
    expect(layer.view.visible).toBe(true)
    expect(clears[0]).toHaveBeenCalledTimes(1)

    layer.setField({ ...initial })
    layer.render({ ...context, viewport: { ...context.viewport, dpr: 2 } })
    expect(clears[0]).toHaveBeenCalledTimes(1)

    layer.render({ ...context, viewport: { ...context.viewport, cssWidth: 300 } })
    expect(clears[0]).toHaveBeenCalledTimes(2)
    layer.setField(field([2]))
    expect(clears[0]).toHaveBeenCalledTimes(2)
    layer.render(context)
    expect(clears[0]).toHaveBeenCalledTimes(3)

    layer.setField(null)
    layer.render(context)
    expect(layer.view.visible).toBe(false)
    expect(clears[0]).toHaveBeenCalledTimes(4)
    layer.render(context)
    expect(clears[0]).toHaveBeenCalledTimes(4)
    layer.destroy()
    layer.destroy()
    expect(layer.view.destroyed).toBe(true)
    expect(paths.every((path) => path.destroyed)).toBe(true)
  })

  it('меняет tint и прозрачность из CSS без перестройки стрелок', async () => {
    document.body.style.setProperty('--canvas-flow-e', '#12345680')
    const { layer, paths, clears } = createLayer()
    layer.setField(field([1]))
    layer.render(frame())
    expect(paths[0]!.tint).toBe(0x123456)
    expect(paths[0]!.alpha).toBeCloseTo(128 / 255)
    document.body.style.setProperty('--canvas-flow-e', '#abcdefa0')
    await Promise.resolve()
    layer.render(frame())
    expect(paths[0]!.tint).toBe(0xabcdef)
    expect(paths[0]!.alpha).toBeCloseTo(160 / 255)
    expect(clears[0]).toHaveBeenCalledTimes(1)
  })
})
