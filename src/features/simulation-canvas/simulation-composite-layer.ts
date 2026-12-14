import { Container } from 'pixi.js'
import type { FlowFieldView } from '@/engine/flow-field-view'
import type { FlowFieldLayer } from '@/renderer/flow-field'
import type {
  MapCanvasLayer,
  MapCanvasLayerRenderContext,
} from '@/renderer/map-canvas'
import {
  SimulationSceneLayer,
  type SimulationLayerData,
} from './simulation-layer'

export interface SimulationCompositeLayerData extends SimulationLayerData {
  readonly flowField?: FlowFieldView | null
  readonly flowFieldEnabled?: boolean
}

/**
 * Объединяет слой стрелок поля потоков (под агентами) и слой эксперимента
 * в один MapCanvasLayer. Слой поля создаётся только при opt-in выбора точки.
 */
export class SimulationCompositeLayer implements MapCanvasLayer {
  readonly view = new Container()
  private readonly sceneLayer: SimulationSceneLayer
  private readonly flowFieldLayer: FlowFieldLayer | null
  private readonly getData: () => SimulationCompositeLayerData
  private lastContext: MapCanvasLayerRenderContext | null = null
  private currentField: FlowFieldView | null | undefined = undefined

  constructor(input: {
    readonly sceneLayer: SimulationSceneLayer
    readonly flowFieldLayer: FlowFieldLayer | null
    readonly getData: () => SimulationCompositeLayerData
  }) {
    this.sceneLayer = input.sceneLayer
    this.flowFieldLayer = input.flowFieldLayer
    this.getData = input.getData
    if (input.flowFieldLayer) {
      this.view.addChild(input.flowFieldLayer.view)
    }
    this.view.addChild(input.sceneLayer.view)
  }

  /**
   * Принудительно обновляет видимое поле и сразу перерисовывает слой по
   * последнему контексту камеры, поэтому галочка работает и на паузе.
   */
  setField(field: FlowFieldView | null): void {
    if (this.currentField === field) return
    this.currentField = field
    if (!this.flowFieldLayer) return
    this.flowFieldLayer.setField(field)
    if (this.lastContext) {
      this.flowFieldLayer.render(this.lastContext)
    }
  }

  render(context: MapCanvasLayerRenderContext): void {
    this.lastContext = context
    if (this.flowFieldLayer) {
      const data = this.getData()
      const desired =
        data.flowFieldEnabled && data.flowField ? data.flowField : null
      if (desired !== this.currentField) {
        this.currentField = desired
        this.flowFieldLayer.setField(desired)
      }
      this.flowFieldLayer.render(context)
    }
    this.sceneLayer.render(context)
  }

  destroy(): void {
    if (this.flowFieldLayer) {
      this.view.removeChild(this.flowFieldLayer.view)
      this.flowFieldLayer.destroy()
    }
    this.view.removeChild(this.sceneLayer.view)
    this.sceneLayer.destroy()
    this.view.destroy({ children: false })
  }
}
