import { Container, Graphics } from 'pixi.js'
import type { MapEntity, MapObstacle } from '@/models/map'
import type { CameraState, CanvasViewport } from './camera'
import { camerasEqual, screensEqual } from './camera'
import {
  rgbaToNumber,
  type CanvasPalette,
  type RgbaColor,
} from './tokens'

const GRID_TARGET_PIXELS = 48
const GRID_MAX_LINES_PER_AXIS = 400

export function chooseGridStep(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1
  const targetWorld = GRID_TARGET_PIXELS / zoom
  const exponent = Math.floor(Math.log10(targetWorld))
  const base = 10 ** exponent
  const normalized = targetWorld / base
  const nice = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10
  return nice * base
}

function withAlpha(color: RgbaColor, alpha: number): { color: number; alpha: number } {
  return { color: rgbaToNumber(color), alpha: Math.max(0, Math.min(1, color.a * alpha)) }
}

function flatVertices(obstacle: MapObstacle): number[] {
  const points: number[] = []
  for (const vertex of obstacle.vertices) {
    points.push(vertex.x, vertex.y)
  }
  return points
}

export class MapScene {
  readonly layer = new Container()
  private readonly gridGraphics = new Graphics()
  private readonly boundaryGraphics = new Graphics()
  private readonly obstaclesGraphics = new Graphics()
  private readonly pointsGraphics = new Graphics()

  private lastMap: MapEntity | null | undefined
  private lastPalette: CanvasPalette | null = null
  private lastCamera: CameraState | null = null
  private lastViewport: CanvasViewport | null = null
  private dirty = true

  constructor() {
    this.layer.addChild(
      this.gridGraphics,
      this.boundaryGraphics,
      this.obstaclesGraphics,
      this.pointsGraphics,
    )
  }

  markDirty(): void {
    this.dirty = true
  }

  render(
    map: MapEntity | null,
    camera: CameraState,
    viewport: CanvasViewport,
    palette: CanvasPalette,
  ): void {
    if (
      !this.dirty &&
      this.lastMap === map &&
      this.lastPalette === palette &&
      this.lastCamera &&
      this.lastViewport &&
      camerasEqual(this.lastCamera, camera) &&
      screensEqual(
        { x: this.lastViewport.cssWidth, y: this.lastViewport.cssHeight },
        { x: viewport.cssWidth, y: viewport.cssHeight },
      )
    ) {
      return
    }

    this.dirty = false
    this.lastMap = map
    this.lastPalette = palette
    this.lastCamera = { center: { ...camera.center }, zoom: camera.zoom }
    this.lastViewport = { ...viewport }

    this.layer.position.set(
      viewport.cssWidth / 2 - camera.center.x * camera.zoom,
      viewport.cssHeight / 2 - camera.center.y * camera.zoom,
    )
    this.layer.scale.set(camera.zoom)

    this.drawGrid(map, camera, viewport, palette)
    this.drawBoundary(map, camera, palette)
    this.drawObstacles(map, camera, palette)
    this.drawPoints(map, camera, palette)
  }

  destroy(): void {
    this.layer.destroy({ children: true })
  }

  private drawGrid(
    map: MapEntity | null,
    camera: CameraState,
    viewport: CanvasViewport,
    palette: CanvasPalette,
  ): void {
    const graphics = this.gridGraphics
    graphics.clear()
    if (viewport.cssWidth <= 0 || viewport.cssHeight <= 0) return

    const halfWidth = viewport.cssWidth / (2 * camera.zoom)
    const halfHeight = viewport.cssHeight / (2 * camera.zoom)
    let minX = camera.center.x - halfWidth
    let maxX = camera.center.x + halfWidth
    let minY = camera.center.y - halfHeight
    let maxY = camera.center.y + halfHeight

    if (map) {
      const mapMinX = map.bounds.x
      const mapMinY = map.bounds.y
      const mapMaxX = map.bounds.x + map.bounds.width
      const mapMaxY = map.bounds.y + map.bounds.height
      minX = Math.max(minX, mapMinX)
      maxX = Math.min(maxX, mapMaxX)
      minY = Math.max(minY, mapMinY)
      maxY = Math.min(maxY, mapMaxY)
      if (minX > maxX || minY > maxY) return
    }

    const step = chooseGridStep(camera.zoom)
    const startX = Math.ceil(minX / step - 1e-9) * step
    const startY = Math.ceil(minY / step - 1e-9) * step
    const xCount = Math.min(GRID_MAX_LINES_PER_AXIS, Math.floor((maxX - startX) / step) + 1)
    const yCount = Math.min(GRID_MAX_LINES_PER_AXIS, Math.floor((maxY - startY) / step) + 1)

    for (let index = 0; index < xCount; index += 1) {
      const x = startX + index * step
      graphics.moveTo(x, minY).lineTo(x, maxY)
    }
    for (let index = 0; index < yCount; index += 1) {
      const y = startY + index * step
      graphics.moveTo(minX, y).lineTo(maxX, y)
    }

    const style = withAlpha(palette.grid, 0.65)
    graphics.stroke({
      width: 1 / camera.zoom,
      color: style.color,
      alpha: style.alpha,
    })
  }

  private drawBoundary(
    map: MapEntity | null,
    camera: CameraState,
    palette: CanvasPalette,
  ): void {
    const graphics = this.boundaryGraphics
    graphics.clear()
    if (!map) return

    const { x, y, width, height } = map.bounds
    const style = withAlpha(palette.boundary, 1)
    graphics
      .rect(x, y, width, height)
      .stroke({ width: 2 / camera.zoom, color: style.color, alpha: style.alpha })
  }

  private drawObstacles(
    map: MapEntity | null,
    camera: CameraState,
    palette: CanvasPalette,
  ): void {
    const graphics = this.obstaclesGraphics
    graphics.clear()
    if (!map) return

    const strokeWidth = 2 / camera.zoom
    const lineStyle = withAlpha(palette.obstacle, 1)
    const fillStyle = withAlpha(palette.obstacle, 0.45)

    for (const obstacle of map.obstacles) {
      if (obstacle.vertices.length < 2) continue
      const points = flatVertices(obstacle)
      if (obstacle.closed) {
        if (obstacle.vertices.length < 3) continue
        graphics
          .poly(points, true)
          .fill({ color: fillStyle.color, alpha: fillStyle.alpha })
          .stroke({ width: strokeWidth, color: lineStyle.color, alpha: lineStyle.alpha })
      } else {
        graphics.moveTo(obstacle.vertices[0]!.x, obstacle.vertices[0]!.y)
        for (let index = 1; index < obstacle.vertices.length; index += 1) {
          graphics.lineTo(obstacle.vertices[index]!.x, obstacle.vertices[index]!.y)
        }
        graphics.stroke({
          width: strokeWidth,
          color: lineStyle.color,
          alpha: lineStyle.alpha,
          cap: 'round',
          join: 'round',
        })
      }
    }
  }

  private drawPoints(
    map: MapEntity | null,
    camera: CameraState,
    palette: CanvasPalette,
  ): void {
    const graphics = this.pointsGraphics
    graphics.clear()
    if (!map) return

    const radius = 5 / camera.zoom
    const pointStyle = withAlpha(palette.point, 1)
    const selectionStyle = withAlpha(palette.selection, 1)
    for (const point of map.points) {
      graphics
        .circle(point.position.x, point.position.y, radius)
        .fill({ color: pointStyle.color, alpha: pointStyle.alpha })
        .stroke({
          width: 1.5 / camera.zoom,
          color: selectionStyle.color,
          alpha: 0.9,
        })
    }
  }
}
