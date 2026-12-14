import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FlowFieldView } from '@/engine/flow-field-view'
import type { FlowFieldLayer } from '@/renderer/flow-field'
import type { Container } from 'pixi.js'
import type { MapCanvasLayerRenderContext } from '@/renderer/map-canvas'
import {
  SimulationCompositeLayer,
  type SimulationCompositeLayerData,
} from './simulation-composite-layer'
import type { SimulationSceneLayer } from './simulation-layer'

const containerState = vi.hoisted(() => ({
  created: [] as Array<{
    children: unknown[]
    removed: unknown[]
    destroyed: boolean
    position: { set: ReturnType<typeof vi.fn> }
    scale: { set: ReturnType<typeof vi.fn> }
  }>,
  set: vi.fn(),
}))

vi.mock('pixi.js', () => {
  class MockContainer {
    children: unknown[] = []
    removed: unknown[] = []
    destroyed = false
    position = { set: containerState.set }
    scale = { set: containerState.set }

    constructor(options?: unknown) {
      containerState.set(options)
      containerState.created.push(
        this as unknown as (typeof containerState.created)[number],
      )
    }
    addChild(...children: unknown[]): unknown {
      this.children.push(...children)
      return children[0]
    }
    removeChild(child: unknown): void {
      this.children = this.children.filter((item) => item !== child)
      this.removed.push(child)
    }
    destroy(): void {
      this.destroyed = true
    }
  }
  class MockGraphics {}
  class MockParticle {}
  class MockParticleContainer {}
  class MockText {}
  return {
    Container: MockContainer,
    Graphics: MockGraphics,
    Particle: MockParticle,
    ParticleContainer: MockParticleContainer,
    Text: MockText,
  }
})

function makeField(): FlowFieldView {
  return {
    pointId: 'point-a',
    originX: 0,
    originY: 0,
    columns: 2,
    rows: 1,
    cellSizeM: 1,
    directions: new Uint8Array([1, 2]),
  }
}

function makeContext(): MapCanvasLayerRenderContext {
  return {
    camera: { center: { x: 1, y: 2 }, zoom: 10 },
    viewport: { cssWidth: 100, cssHeight: 80, dpr: 1 },
    palette: {} as MapCanvasLayerRenderContext['palette'],
    map: null,
    deltaSeconds: 0,
  }
}

beforeEach(() => {
  containerState.created.length = 0
  containerState.set.mockClear()
})

describe('SimulationCompositeLayer: слой поля под агентами', () => {
  it('ставит поле первым, обновляет по setField даже на паузе и сбрасывает', () => {
    const flowView = { id: 'flow' } as unknown as Container
    const sceneView = { id: 'scene' } as unknown as Container
    const flowSetField = vi.fn()
    const flowRender = vi.fn()
    const flowDestroy = vi.fn()
    const sceneRender = vi.fn()
    const sceneDestroy = vi.fn()
    const flowLayer = {
      view: flowView,
      setField: flowSetField,
      render: flowRender,
      destroy: flowDestroy,
    } as unknown as FlowFieldLayer
    const sceneLayer = {
      view: sceneView,
      render: sceneRender,
      destroy: sceneDestroy,
    }
    let data: SimulationCompositeLayerData = {
      frame: null,
      agents: [],
      selectedAgent: null,
      selectedPointId: 'point-a',
      flowField: null,
      flowFieldEnabled: false,
    }
    const composite = new SimulationCompositeLayer({
      sceneLayer: sceneLayer as unknown as SimulationSceneLayer,
      flowFieldLayer: flowLayer,
      getData: () => data,
    })

    expect(composite.view.children).toEqual([flowView, sceneView])
    const context = makeContext()
    composite.render(context)
    expect(flowSetField).toHaveBeenLastCalledWith(null)
    expect(flowRender).toHaveBeenCalledWith(context)
    expect(sceneRender).toHaveBeenCalledWith(context)

    const field = makeField()
    data = {
      ...data,
      flowField: field,
      flowFieldEnabled: true,
    }
    composite.render(context)
    expect(flowSetField).toHaveBeenLastCalledWith(field)
    expect(flowSetField).toHaveBeenCalledTimes(2)

    composite.render(context)
    expect(flowSetField).toHaveBeenCalledTimes(2)
    const renderCount = flowRender.mock.calls.length

    // Смена галочки на паузе: без нового кадра вызывается setField и render.
    composite.setField(null)
    expect(flowSetField).toHaveBeenLastCalledWith(null)
    expect(flowRender.mock.calls.length).toBe(renderCount + 1)
    expect(flowRender).toHaveBeenLastCalledWith(context)

    composite.setField(field)
    expect(flowSetField).toHaveBeenLastCalledWith(field)
    expect(flowRender).toHaveBeenLastCalledWith(context)

    composite.destroy()
    expect(flowDestroy).toHaveBeenCalledTimes(1)
    expect(sceneDestroy).toHaveBeenCalledTimes(1)
    expect(composite.view.parent).toBeUndefined()
    expect(containerState.created[0]?.destroyed).toBe(true)
  })
})
