import { Container, Graphics } from 'pixi.js'
import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import type { CameraState, CanvasViewport } from './camera'
import { camerasEqual } from './camera'
import { tessellateEvenOddPolygon } from './even-odd-fill'
import {
  boundsIntersect,
  expandBounds,
  gridLineCoordinates,
  intersectBounds,
  viewportLocalBounds,
  withAlpha,
  type LocalBounds,
} from './scene-frame'
import type { CanvasPalette } from './tokens'

const GRID_TARGET_PIXELS = 48
const GRID_MAX_LINES_PER_AXIS = 400
const GRID_ALPHA = 0.65
const OBSTACLE_FILL_ALPHA = 0.45
const POINT_RADIUS_PIXELS = 5
const POINT_STROKE_PIXELS = 1.5
const POINT_STROKE_ALPHA = 0.9
const CULL_MARGIN_PIXELS = 4

export interface MapSceneGridOptions {
  stepMeters: number
  originX: number
  originY: number
}

export function chooseGridStep(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1
  const targetWorld = GRID_TARGET_PIXELS / zoom
  const exponent = Math.floor(Math.log10(targetWorld))
  const base = 10 ** exponent
  const normalized = targetWorld / base
  const nice = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10
  return nice * base
}

function flatLocalVertices(vertices: readonly Vec2[]): number[] {
  const points: number[] = []
  for (const vertex of vertices) {
    points.push(vertex.x, vertex.y)
  }
  return points
}

interface LocalVerticesResult {
  points: Vec2[]
  bounds: LocalBounds
}

function localizeVertices(
  vertices: readonly Vec2[],
  originX: number,
  originY: number,
): LocalVerticesResult | null {
  const points: Vec2[] = []
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const vertex of vertices) {
    if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y)) return null
    const x = vertex.x - originX
    const y = vertex.y - originY
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    points.push({ x, y })
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }

  if (points.length === 0) return null
  return { points, bounds: { minX, maxX, minY, maxY } }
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
  private lastGridKey = ''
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
    grid?: MapSceneGridOptions | null,
  ): void {
    const gridKey =
      grid && Number.isFinite(grid.stepMeters) && grid.stepMeters > 0
        ? `${grid.stepMeters}:${grid.originX}:${grid.originY}`
        : ''
    if (
      !this.dirty &&
      this.lastMap === map &&
      this.lastPalette === palette &&
      this.lastCamera &&
      this.lastViewport &&
      this.lastGridKey === gridKey &&
      camerasEqual(this.lastCamera, camera) &&
      this.lastViewport.cssWidth === viewport.cssWidth &&
      this.lastViewport.cssHeight === viewport.cssHeight &&
      this.lastViewport.dpr === viewport.dpr
    ) {
      return
    }

    this.dirty = false
    this.lastMap = map
    this.lastPalette = palette
    this.lastCamera = { center: { ...camera.center }, zoom: camera.zoom }
    this.lastViewport = { ...viewport }
    this.lastGridKey = gridKey

    // Локальное начало совпадает с центром камеры: все координаты,
    // передаваемые в PixiJS (Float32), остаются небольшими даже при
    // больших мировых смещениях и предельном масштабе.
    const originX = camera.center.x
    const originY = camera.center.y
    this.layer.position.set(viewport.cssWidth / 2, viewport.cssHeight / 2)
    this.layer.scale.set(camera.zoom)

    const visibleBounds = viewportLocalBounds(camera, viewport)
    this.drawGrid(map, camera, visibleBounds, originX, originY, palette, grid)
    this.drawBoundary(map, camera, visibleBounds, originX, originY, palette)
    this.drawObstacles(map, camera, visibleBounds, originX, originY, palette)
    this.drawPoints(map, camera, visibleBounds, originX, originY, palette)
  }

  destroy(): void {
    this.layer.destroy({ children: true })
  }

  private drawGrid(
    map: MapEntity | null,
    camera: CameraState,
    visibleBounds: LocalBounds | null,
    originX: number,
    originY: number,
    palette: CanvasPalette,
    grid?: MapSceneGridOptions | null,
  ): void {
    const graphics = this.gridGraphics
    graphics.clear()
    if (!visibleBounds) return

    let drawBounds = visibleBounds
    if (map) {
      const mapBounds: LocalBounds = {
        minX: map.bounds.x - originX,
        maxX: map.bounds.x + map.bounds.width - originX,
        minY: map.bounds.y - originY,
        maxY: map.bounds.y + map.bounds.height - originY,
      }
      const clipped = intersectBounds(visibleBounds, mapBounds)
      if (!clipped) return
      drawBounds = clipped
    }

    const customGrid =
      grid &&
      Number.isFinite(grid.stepMeters) &&
      grid.stepMeters > 0 &&
      Number.isFinite(grid.originX) &&
      Number.isFinite(grid.originY)
        ? grid
        : null
    const step = customGrid ? customGrid.stepMeters : chooseGridStep(camera.zoom)
    const gridOriginX = customGrid ? customGrid.originX : 0
    const gridOriginY = customGrid ? customGrid.originY : 0
    const columns = gridLineCoordinates(
      drawBounds.minX,
      drawBounds.maxX,
      originX - gridOriginX,
      step,
      GRID_MAX_LINES_PER_AXIS,
    )
    const rows = gridLineCoordinates(
      drawBounds.minY,
      drawBounds.maxY,
      originY - gridOriginY,
      step,
      GRID_MAX_LINES_PER_AXIS,
    )
    if (columns.count === 0 && rows.count === 0) return

    for (let index = 0; index < columns.count; index += 1) {
      const x = columns.start + index * step
      graphics.moveTo(x, drawBounds.minY).lineTo(x, drawBounds.maxY)
    }
    for (let index = 0; index < rows.count; index += 1) {
      const y = rows.start + index * step
      graphics.moveTo(drawBounds.minX, y).lineTo(drawBounds.maxX, y)
    }

    const style = withAlpha(palette.grid, GRID_ALPHA)
    if (style.alpha <= 0) return
    graphics.stroke({
      width: 1 / camera.zoom,
      color: style.color,
      alpha: style.alpha,
    })
  }

  private drawBoundary(
    map: MapEntity | null,
    camera: CameraState,
    visibleBounds: LocalBounds | null,
    originX: number,
    originY: number,
    palette: CanvasPalette,
  ): void {
    const graphics = this.boundaryGraphics
    graphics.clear()
    if (!map || !visibleBounds) return

    const x = map.bounds.x - originX
    const y = map.bounds.y - originY
    const width = map.bounds.width
    const height = map.bounds.height
    const strokeWidth = 2 / camera.zoom
    const bounds: LocalBounds = {
      minX: x,
      maxX: x + width,
      minY: y,
      maxY: y + height,
    }
    if (!boundsIntersect(bounds, expandBounds(visibleBounds, strokeWidth))) return

    const style = withAlpha(palette.boundary, 1)
    if (style.alpha <= 0) return
    graphics
      .rect(x, y, width, height)
      .stroke({ width: strokeWidth, color: style.color, alpha: style.alpha })
  }

  private drawObstacles(
    map: MapEntity | null,
    camera: CameraState,
    visibleBounds: LocalBounds | null,
    originX: number,
    originY: number,
    palette: CanvasPalette,
  ): void {
    const graphics = this.obstaclesGraphics
    graphics.clear()
    if (!map || !visibleBounds) return

    const strokeWidth = 2 / camera.zoom
    const lineStyle = withAlpha(palette.obstacle, 1)
    const fillStyle = withAlpha(palette.obstacle, OBSTACLE_FILL_ALPHA)
    const cullMargin = Math.max(strokeWidth * 2, CULL_MARGIN_PIXELS / camera.zoom)
    const cullBounds = expandBounds(visibleBounds, cullMargin)

    for (const obstacle of map.obstacles) {
      if (obstacle.vertices.length < 2) continue
      const localized = localizeVertices(obstacle.vertices, originX, originY)
      if (!localized) continue
      if (!boundsIntersect(localized.bounds, cullBounds)) continue

      if (obstacle.closed) {
        if (obstacle.vertices.length < 3) continue
        if (fillStyle.alpha > 0) {
          const triangles = tessellateEvenOddPolygon(localized.points)
          if (triangles.length > 0) {
            for (const triangle of triangles) {
              graphics.poly(
                [
                  triangle.a.x,
                  triangle.a.y,
                  triangle.b.x,
                  triangle.b.y,
                  triangle.c.x,
                  triangle.c.y,
                ],
                true,
              )
            }
            graphics.fill({ color: fillStyle.color, alpha: fillStyle.alpha })
          }
        }
        if (lineStyle.alpha > 0) {
          graphics
            .poly(flatLocalVertices(localized.points), true)
            .stroke({ width: strokeWidth, color: lineStyle.color, alpha: lineStyle.alpha })
        }
      } else {
        if (lineStyle.alpha <= 0) continue
        graphics.moveTo(localized.points[0]!.x, localized.points[0]!.y)
        for (let index = 1; index < localized.points.length; index += 1) {
          graphics.lineTo(localized.points[index]!.x, localized.points[index]!.y)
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
    visibleBounds: LocalBounds | null,
    originX: number,
    originY: number,
    palette: CanvasPalette,
  ): void {
    const graphics = this.pointsGraphics
    graphics.clear()
    if (!map || !visibleBounds) return

    const radius = POINT_RADIUS_PIXELS / camera.zoom
    const strokeWidth = POINT_STROKE_PIXELS / camera.zoom
    const cullBounds = expandBounds(visibleBounds, radius + strokeWidth)
    const pointStyle = withAlpha(palette.point, 1)
    const selectionStyle = withAlpha(palette.selection, POINT_STROKE_ALPHA)
    const hasPointFill = pointStyle.alpha > 0
    const hasSelectionStroke = selectionStyle.alpha > 0
    if (!hasPointFill && !hasSelectionStroke) return

    for (const point of map.points) {
      if (!Number.isFinite(point.position.x) || !Number.isFinite(point.position.y)) continue
      const x = point.position.x - originX
      const y = point.position.y - originY
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      if (
        x < cullBounds.minX ||
        x > cullBounds.maxX ||
        y < cullBounds.minY ||
        y > cullBounds.maxY
      ) {
        continue
      }

      graphics.circle(x, y, radius)
      if (hasPointFill) {
        graphics.fill({ color: pointStyle.color, alpha: pointStyle.alpha })
      }
      if (hasSelectionStroke) {
        graphics.stroke({
          width: strokeWidth,
          color: selectionStyle.color,
          alpha: selectionStyle.alpha,
        })
      }
    }
  }
}
