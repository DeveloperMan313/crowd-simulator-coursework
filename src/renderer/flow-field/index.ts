import { Container, Graphics } from 'pixi.js'
import type { FlowFieldView } from '@/engine/flow-field-view'
import { DIRECTION_COUNT, DIRECTION_DX, DIRECTION_DY } from '@/engine/navigation'
import type { CameraState, CanvasViewport } from '../camera'
import type { MapCanvasLayer, MapCanvasLayerContext } from '../map-canvas'
import {
  observeThemeChanges,
  parseCssColorFallback,
  resolveCssColor,
  resolveCssVariable,
  rgbaToNumber,
} from '../tokens'

export interface FlowFieldLayer extends MapCanvasLayer {
  setField(field: FlowFieldView | null): void
  destroy(): void
}

// Порядок соответствует DIRECTION_DX/DY: восток, затем по часовой стрелке.
const DIRECTION_TOKENS = ['e', 'se', 's', 'sw', 'w', 'nw', 'n', 'ne'] as const
const MIN_ARROW_SPACING_PX = 20
const MAX_ARROW_LENGTH_PX = 16

function sameField(a: FlowFieldView, b: FlowFieldView): boolean {
  return (
    a.directions === b.directions &&
    a.cellSizeM === b.cellSizeM &&
    a.columns === b.columns &&
    a.rows === b.rows &&
    a.originX === b.originX &&
    a.originY === b.originY
  )
}

function firstSample(min: number, stride: number): number {
  return Math.ceil(Math.max(0, min) / stride) * stride
}

function drawArrows(
  graphics: readonly Graphics[],
  field: FlowFieldView,
  camera: CameraState,
  viewport: CanvasViewport,
): void {
  const { originX, originY, cellSizeM, columns, rows, directions } = field
  const cellPx = cellSizeM * camera.zoom
  if (
    !(cellPx > 0) || !Number.isFinite(cellPx) ||
    !(viewport.cssWidth > 0) || !(viewport.cssHeight > 0)
  ) return

  // Кратный степени двойки шаг привязан к началу мировой сетки, не к экрану.
  const stride = 2 ** Math.max(0, Math.ceil(Math.log2(MIN_ARROW_SPACING_PX / cellPx)))
  if (!Number.isFinite(stride)) return

  // Центры ячеек отсчитываются относительно центра общей камеры. PixiJS
  // преобразует CSS-пиксели в физические через resolution общего canvas.
  const startX = (originX - camera.center.x) * camera.zoom + cellPx / 2
  const startY = (originY - camera.center.y) * camera.zoom + cellPx / 2
  const halfWidth = viewport.cssWidth / 2
  const halfHeight = viewport.cssHeight / 2
  const minColumn = firstSample((-halfWidth - startX) / cellPx, stride)
  const minRow = firstSample((-halfHeight - startY) / cellPx, stride)
  const maxColumn = Math.min(columns - 1, (halfWidth - startX) / cellPx)
  const maxRow = Math.min(rows - 1, (halfHeight - startY) / cellPx)
  const length = Math.min(MAX_ARROW_LENGTH_PX, cellPx * stride * 0.65)
  const headLength = length * 0.4
  const headHalfWidth = length * 0.25
  let usedDirections = 0

  for (let row = minRow; row <= maxRow; row += stride) {
    const y = startY + row * cellPx
    for (let column = minColumn; column <= maxColumn; column += stride) {
      const index = row * columns + column
      const direction = (directions[index] ?? 0) - 1
      // NONE (включая недоступные и заблокированные ячейки) и GOAL
      // не кодируют направление. Не рисуем и остальные неизвестные байты.
      if (direction < 0 || direction >= DIRECTION_COUNT) continue

      const dx = DIRECTION_DX[direction]!
      const dy = DIRECTION_DY[direction]!
      if (dx === 0 && dy === 0) continue
      const factor = dx !== 0 && dy !== 0 ? Math.SQRT1_2 : 1
      const ux = dx * factor
      const uy = dy * factor
      const x = startX + column * cellPx
      const tipX = x + ux * length
      const tipY = y + uy * length
      const headX = tipX - ux * headLength
      const headY = tipY - uy * headLength
      graphics[direction]!
        .moveTo(x, y)
        .lineTo(tipX, tipY)
        .moveTo(headX - uy * headHalfWidth, headY + ux * headHalfWidth)
        .lineTo(tipX, tipY)
        .lineTo(headX + uy * headHalfWidth, headY - ux * headHalfWidth)
      usedDirections |= 1 << direction
    }
  }

  for (let direction = 0; direction < DIRECTION_COUNT; direction += 1) {
    if (usedDirections & (1 << direction)) {
      graphics[direction]!.stroke({ color: 0xffffff, width: 1.7, cap: 'round', join: 'round' })
    }
  }
}

/**
 * Слой для MapCanvas или дочерний слой SimulationSceneLayer. Контейнер
 * добавляется под нетрансформированный корень; он сам применяет общую камеру.
 * setField(null) выключает слой на следующем render. Буферы поля неизменяемы:
 * при смене содержимого передайте новый массив, без копий на кадр.
 */
export function createFlowFieldLayer(_context: MapCanvasLayerContext): FlowFieldLayer {
  const view = new Container({ visible: false, eventMode: 'none' })
  const graphics = Array.from({ length: DIRECTION_COUNT }, () => new Graphics())
  view.addChild(...graphics)
  let field: FlowFieldView | null = null
  let lastField: FlowFieldView | null = null
  let lastRender: {
    x: number
    y: number
    zoom: number
    width: number
    height: number
  } | null = null
  let paletteDirty = true
  const stopThemeObserver = observeThemeChanges(() => {
    paletteDirty = true
  })

  return {
    view,
    setField(nextField) {
      if (!view.destroyed) field = nextField
    },
    render({ camera, viewport }) {
      if (view.destroyed) return
      if (!field) {
        if (lastField) {
          view.visible = false
          for (const path of graphics) path.clear()
          lastField = null
          lastRender = null
        }
        return
      }

      if (paletteDirty && typeof document !== 'undefined') {
        const style = getComputedStyle(document.body ?? document.documentElement)
        for (const [direction, token] of DIRECTION_TOKENS.entries()) {
          const value = resolveCssVariable(style.getPropertyValue(`--canvas-flow-${token}`), style)
          const color = parseCssColorFallback(value) ?? (value ? resolveCssColor(value) : null)
          graphics[direction]!.tint = color ? rgbaToNumber(color) : 0xffffff
          graphics[direction]!.alpha = color?.a ?? 0
        }
        paletteDirty = false
      }

      const { x, y } = camera.center
      const { zoom } = camera
      const { cssWidth: width, cssHeight: height } = viewport
      if (
        lastField && sameField(lastField, field) && lastRender &&
        lastRender.x === x && lastRender.y === y && lastRender.zoom === zoom &&
        lastRender.width === width && lastRender.height === height
      ) return

      lastField = field
      lastRender = { x, y, zoom, width, height }
      view.visible = true
      view.position.set(width / 2, height / 2)
      for (const path of graphics) path.clear()
      drawArrows(graphics, field, camera, viewport)
    },
    destroy() {
      stopThemeObserver()
      field = null
      lastField = null
      lastRender = null
      if (!view.destroyed) view.destroy({ children: true, context: true })
    },
  }
}
