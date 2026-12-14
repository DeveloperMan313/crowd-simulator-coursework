import {
  Container,
  Graphics,
  Particle,
  ParticleContainer,
  Text,
  type Application,
  type Texture,
} from 'pixi.js'
import type { Agent } from '@/models/group'
import type { SelectedAgentDetails, PointLoadState } from '@/engine/core'
import { camerasEqual, type CameraState, type CanvasViewport } from '@/renderer/camera'
import type { MapCanvasLayer, MapCanvasLayerRenderContext } from '@/renderer/map-canvas'
import {
  palettesEqual,
  rgbaToNumber,
  type CanvasPalette,
} from '@/renderer/tokens'
import {
  computeVelocityArrow,
  formatOccupancy,
  occupancyRatio,
} from './geometry'
import type { SimulationFrame } from './snapshot'

const CIRCLE_TEXTURE_SIZE = 64
const CIRCLE_RADIUS = CIRCLE_TEXTURE_SIZE / 2
const OCCUPANCY_RADIUS_PX = 11
const OCCUPANCY_STROKE_PX = 3
const LABEL_OFFSET_X_PX = 14
const LABEL_OFFSET_Y_PX = -14
// Маршрут шире вектора скорости, чтобы на совпадающем прямом участке
// оба цвета оставались различимы без смещения линии или конца вектора.
const ROUTE_STROKE_PX = 5
const SELECTION_STROKE_PX = 2.5
const SELECTION_PADDING_PX = 3
const VELOCITY_STROKE_PX = 2.5

export interface SimulationLayerData {
  readonly frame: SimulationFrame | null
  readonly agents: readonly Agent[]
  readonly selectedAgent: SelectedAgentDetails | null
  /** Opt-in выбор точки карты; слой подсвечивает её кольцом. */
  readonly selectedPointId?: string | null
}

export type SimulationLayerDataSource = () => SimulationLayerData

function generatedCircleTexture(app: Application): Texture {
  const circle = new Graphics()
    .circle(CIRCLE_RADIUS, CIRCLE_RADIUS, CIRCLE_RADIUS)
    .fill({ color: 0xffffff })
  const texture = app.renderer.generateTexture({
    target: circle,
    resolution: 1,
    antialias: true,
  })
  circle.destroy()
  return texture
}

/**
 * Слой эксперимента поверх общего MapCanvas. Агенты отрисовываются одним
 * ParticleContainer с переиспользуемыми частицами и общей круглой текстурой
 * (без DOM-элементов на агента). Остальные элементы — единичные Graphics и
 * пул текстов заполненности помещений.
 */
export class SimulationSceneLayer implements MapCanvasLayer {
  readonly view = new Container()
  private readonly occupancyGraphics = new Graphics()
  private readonly routeGraphics = new Graphics()
  private readonly selectionGraphics = new Graphics()
  private readonly velocityGraphics = new Graphics()
  private readonly pointSelectionGraphics = new Graphics()
  private readonly labels = new Container()
  private readonly agentTexture: Texture
  private readonly agentsContainer: ParticleContainer
  private readonly particlePool: Particle[] = []
  private readonly labelPool = new Map<string, Text>()

  private lastFrame: SimulationFrame | null | undefined
  private lastAgents: readonly Agent[] | null = null
  private lastSelected: SelectedAgentDetails | null | undefined
  private lastSelectedPointId: string | null | undefined
  private lastMap: MapCanvasLayerRenderContext['map'] | undefined
  private lastCamera: CameraState | null = null
  private lastViewport: CanvasViewport | null = null
  private lastPalette: CanvasPalette | null = null
  private lastTint = -1
  private labelColor = -1
  private destroyed = false

  constructor(app: Application, private readonly getData: SimulationLayerDataSource) {
    this.agentTexture = generatedCircleTexture(app)
    this.agentsContainer = new ParticleContainer({
      texture: this.agentTexture,
      dynamicProperties: {
        position: true,
        color: true,
        vertex: false,
        rotation: false,
        uvs: false,
      },
    })
    this.view.addChild(
      this.routeGraphics,
      this.occupancyGraphics,
      this.agentsContainer,
      this.selectionGraphics,
      this.velocityGraphics,
      this.pointSelectionGraphics,
      this.labels,
    )
  }

  render(context: MapCanvasLayerRenderContext): void {
    if (this.destroyed) return
    const data = this.getData()
    const paletteChanged =
      !this.lastPalette || !palettesEqual(this.lastPalette, context.palette)
    const cameraChanged =
      !this.lastCamera ||
      !camerasEqual(this.lastCamera, context.camera)
    const viewportChanged =
      !this.lastViewport ||
      this.lastViewport.cssWidth !== context.viewport.cssWidth ||
      this.lastViewport.cssHeight !== context.viewport.cssHeight ||
      this.lastViewport.dpr !== context.viewport.dpr
    const agentsChanged = this.lastAgents !== data.agents
    const selectedPointId = data.selectedPointId ?? null
    const selectedPointChanged =
      this.lastSelectedPointId === undefined ||
      this.lastSelectedPointId !== selectedPointId
    const mapChanged = this.lastMap !== context.map
    const dataChanged =
      this.lastFrame === undefined ||
      this.lastFrame !== data.frame ||
      agentsChanged ||
      this.lastSelected !== data.selectedAgent ||
      selectedPointChanged ||
      mapChanged

    if (!paletteChanged && !cameraChanged && !viewportChanged && !dataChanged) {
      return
    }

    this.lastFrame = data.frame
    this.lastAgents = data.agents
    this.lastSelected = data.selectedAgent
    this.lastSelectedPointId = selectedPointId
    this.lastMap = context.map
    this.lastCamera = {
      center: { ...context.camera.center },
      zoom: context.camera.zoom,
    }
    this.lastViewport = { ...context.viewport }
    this.lastPalette = context.palette

    const { camera, viewport, palette } = context
    this.view.position.set(viewport.cssWidth / 2, viewport.cssHeight / 2)
    this.view.scale.set(camera.zoom)

    if (
      viewport.cssWidth <= 0 ||
      viewport.cssHeight <= 0 ||
      !(camera.zoom > 0) ||
      !Number.isFinite(camera.zoom)
    ) {
      this.clearVisuals()
      return
    }

    const originX = camera.center.x
    const originY = camera.center.y
    const zoom = camera.zoom

    this.updateAgents(data, originX, originY, palette, agentsChanged, paletteChanged)
    this.drawOccupancy(data.frame, originX, originY, zoom, palette)
    this.drawSelectedPoint(
      context.map,
      data.frame,
      selectedPointId,
      originX,
      originY,
      zoom,
      palette,
    )
    this.drawSelectedAgent(data.selectedAgent, originX, originY, zoom, palette)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.view.destroy({ children: true })
    this.agentTexture.destroy(true)
    this.labelPool.clear()
    this.particlePool.length = 0
  }

  private clearVisuals(): void {
    this.occupancyGraphics.clear()
    this.routeGraphics.clear()
    this.selectionGraphics.clear()
    this.velocityGraphics.clear()
    this.pointSelectionGraphics.clear()
    for (const label of this.labelPool.values()) {
      label.visible = false
    }
  }

  private updateAgents(
    data: SimulationLayerData,
    originX: number,
    originY: number,
    palette: CanvasPalette,
    agentsChanged: boolean,
    paletteChanged: boolean,
  ): void {
    const agents = data.agents
    const frame = data.frame
    const count = agents.length
    const textureSize =
      Number.isFinite(this.agentTexture.width) && this.agentTexture.width > 0
        ? this.agentTexture.width
        : CIRCLE_TEXTURE_SIZE

    while (this.particlePool.length < count) {
      this.particlePool.push(
        new Particle({
          texture: this.agentTexture,
          anchorX: 0.5,
          anchorY: 0.5,
          alpha: 0,
        }),
      )
    }

    const children = this.agentsContainer.particleChildren
    let childrenChanged = false
    if (children.length !== count) {
      children.length = count
      for (let index = 0; index < count; index += 1) {
        children[index] = this.particlePool[index]!
      }
      childrenChanged = true
    }

    const tint = rgbaToNumber(palette.agent)
    const tintChanged = tint !== this.lastTint
    this.lastTint = tint
    const staticChanged = agentsChanged || childrenChanged || paletteChanged

    for (let index = 0; index < count; index += 1) {
      const particle = this.particlePool[index]!
      const agent = agents[index]!
      if (agentsChanged || childrenChanged) {
        const scale = (agent.radiusM * 2) / textureSize
        particle.scaleX = scale
        particle.scaleY = scale
      }
      if (tintChanged || agentsChanged || childrenChanged) {
        particle.tint = tint
      }

      const active =
        frame !== null &&
        index < frame.count &&
        index < frame.x.length &&
        index < frame.y.length &&
        index < frame.active.length &&
        Boolean(frame.active[index])
      const x = frame && index < frame.x.length ? frame.x[index]! : Number.NaN
      const y = frame && index < frame.y.length ? frame.y[index]! : Number.NaN
      const visible =
        active &&
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        Number.isFinite(originX) &&
        Number.isFinite(originY)
      if (visible) {
        particle.x = x - originX
        particle.y = y - originY
        particle.alpha = palette.agent.a
      } else {
        particle.x = 0
        particle.y = 0
        particle.alpha = 0
      }
    }

    if (staticChanged) {
      this.agentsContainer.update()
    }
  }

  private drawOccupancy(
    frame: SimulationFrame | null,
    originX: number,
    originY: number,
    zoom: number,
    palette: CanvasPalette,
  ): void {
    const graphics = this.occupancyGraphics
    graphics.clear()
    const points: readonly PointLoadState[] = frame?.points ?? []
    if (points.length === 0) {
      for (const label of this.labelPool.values()) label.visible = false
      return
    }

    const ringRadius = OCCUPANCY_RADIUS_PX / zoom
    const strokeWidth = OCCUPANCY_STROKE_PX / zoom
    const trackColor = rgbaToNumber(palette.point)
    const trackAlpha = Math.max(0.2, palette.point.a * 0.3)
    const fillColor = rgbaToNumber(palette.point)
    const fillAlpha = Math.max(0.6, palette.point.a)
    const seen = new Set<string>()
    const labelColor = rgbaToNumber(palette.point)

    if (labelColor !== this.labelColor) {
      this.labelColor = labelColor
      for (const label of this.labelPool.values()) {
        label.style.fill = labelColor
      }
    }

    for (const point of points) {
      const px = point.position?.x
      const py = point.position?.y
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue
      const x = px! - originX
      const y = py! - originY
      seen.add(point.pointId)

      graphics
        .circle(x, y, ringRadius)
        .stroke({ width: strokeWidth, color: trackColor, alpha: trackAlpha })
      const ratio = occupancyRatio(point.occupancy, point.capacity)
      if (ratio > 0) {
        const start = -Math.PI / 2
        const end = start + ratio * Math.PI * 2
        // Явный moveTo не даёт Pixi соединить дугу с текущей точкой пути.
        graphics
          .moveTo(
            x + ringRadius * Math.cos(start),
            y + ringRadius * Math.sin(start),
          )
          .arc(x, y, ringRadius, start, end)
          .stroke({
            width: strokeWidth,
            color: fillColor,
            alpha: fillAlpha,
            cap: 'round',
          })
      }

      const text = formatOccupancy(point)
      let label = this.labelPool.get(point.pointId)
      if (!label) {
        label = new Text({
          text,
          style: {
            fontFamily: 'sans-serif',
            fontSize: 11,
            fill: labelColor,
          },
          anchor: { x: 0, y: 0.5 },
        })
        this.labelPool.set(point.pointId, label)
        this.labels.addChild(label)
      } else if (label.text !== text) {
        label.text = text
      }
      label.visible = true
      label.position.set(x + LABEL_OFFSET_X_PX / zoom, y + LABEL_OFFSET_Y_PX / zoom)
      label.scale.set(1 / zoom)
    }

    for (const [pointId, label] of this.labelPool) {
      if (!seen.has(pointId)) label.visible = false
    }
  }

  private drawSelectedPoint(
    map: MapCanvasLayerRenderContext['map'],
    frame: SimulationFrame | null,
    selectedPointId: string | null,
    originX: number,
    originY: number,
    zoom: number,
    palette: CanvasPalette,
  ): void {
    const graphics = this.pointSelectionGraphics
    graphics.clear()
    if (!selectedPointId) return
    const mapPoint = map?.points.find((point) => point.id === selectedPointId)
    const livePoint = frame?.points.find(
      (point) => point.pointId === selectedPointId,
    )
    const position = mapPoint?.position ?? livePoint?.position
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
      return
    }
    if (palette.selection.a <= 0) return
    const radius = (OCCUPANCY_RADIUS_PX + 5) / zoom
    graphics
      .circle(position.x - originX, position.y - originY, radius)
      .stroke({
        width: SELECTION_STROKE_PX / zoom,
        color: rgbaToNumber(palette.selection),
        alpha: palette.selection.a,
      })
  }

  private drawSelectedAgent(
    selected: SelectedAgentDetails | null,
    originX: number,
    originY: number,
    zoom: number,
    palette: CanvasPalette,
  ): void {
    const routeGraphics = this.routeGraphics
    const selectionGraphics = this.selectionGraphics
    const velocityGraphics = this.velocityGraphics
    routeGraphics.clear()
    selectionGraphics.clear()
    velocityGraphics.clear()
    if (!selected) return

    const onMap = selected.phase === 'on-map'
    const routePoints = selected.route?.points ?? []
    if (onMap && routePoints.length >= 2 && palette.route.a > 0) {
      let started = false
      for (const point of routePoints) {
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
        const x = point.x - originX
        const y = point.y - originY
        if (!started) {
          routeGraphics.moveTo(x, y)
          started = true
        } else {
          routeGraphics.lineTo(x, y)
        }
      }
      if (started) {
        routeGraphics.stroke({
          width: ROUTE_STROKE_PX / zoom,
          color: rgbaToNumber(palette.route),
          alpha: palette.route.a,
          cap: 'round',
          join: 'round',
        })
      }
    }

    const px = selected.position.x
    const py = selected.position.y
    const positionFinite = Number.isFinite(px) && Number.isFinite(py)
    if (!onMap || !positionFinite) return

    const x = px - originX
    const y = py - originY
    const radius =
      Number.isFinite(selected.radiusM) && selected.radiusM > 0
        ? selected.radiusM
        : 0.25
    if (palette.selection.a > 0) {
      selectionGraphics
        .circle(x, y, radius + SELECTION_PADDING_PX / zoom)
        .stroke({
          width: SELECTION_STROKE_PX / zoom,
          color: rgbaToNumber(palette.selection),
          alpha: palette.selection.a,
        })
    }

    const arrow = computeVelocityArrow(
      selected.position,
      selected.velocity,
      zoom,
    )
    if (arrow && palette.speed.a > 0) {
      const color = rgbaToNumber(palette.speed)
      const startX = arrow.start.x - originX
      const startY = arrow.start.y - originY
      const tipX = arrow.tip.x - originX
      const tipY = arrow.tip.y - originY
      const leftX = arrow.left.x - originX
      const leftY = arrow.left.y - originY
      const rightX = arrow.right.x - originX
      const rightY = arrow.right.y - originY
      velocityGraphics
        .moveTo(startX, startY)
        .lineTo(tipX, tipY)
        .moveTo(tipX, tipY)
        .lineTo(leftX, leftY)
        .moveTo(tipX, tipY)
        .lineTo(rightX, rightY)
        .stroke({
          width: VELOCITY_STROKE_PX / zoom,
          color,
          alpha: palette.speed.a,
          cap: 'round',
          join: 'round',
        })
    }
  }
}


