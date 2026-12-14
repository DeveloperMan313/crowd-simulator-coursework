import { useEffect, useRef, useState } from 'react'
import { Application, UPDATE_PRIORITY, type Container, type Ticker } from 'pixi.js'
import { cn } from '@/lib/utils'
import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import { CameraController, type CanvasToolHandlers } from './camera-controller'
import type { CameraState, CanvasViewport } from './camera'
import { MapScene, type MapSceneGridOptions } from './map-scene'
import {
  observeThemeChanges,
  palettesEqual,
  readDocumentCanvasPalette,
  rgbaToNumber,
  type CanvasPalette,
} from './tokens'

export interface MapCanvasViewChange {
  camera: CameraState
  viewport: CanvasViewport
}

export interface MapCanvasGridOptions {
  /** Шаг видимой сетки в метрах (может быть кратен шагу привязки). */
  stepMeters: number
  origin: Vec2
}

export interface MapCanvasLayerContext {
  readonly app: Application
  readonly controller: CameraController
}

export interface MapCanvasLayerRenderContext {
  readonly camera: CameraState
  readonly viewport: CanvasViewport
  readonly palette: CanvasPalette
  readonly map: MapEntity | null
  readonly deltaSeconds: number
}

/**
 * Дополнительный слой PixiJS поверх карты. MapCanvas владеет порядком
 * отрисовки и временем жизни контейнера; слой переиспользует общую камеру
 * и локальное начало координат сцены (центр камеры).
 */
export interface MapCanvasLayer {
  readonly view: Container
  render(context: MapCanvasLayerRenderContext): void
  destroy?(): void
}

export interface MapCanvasProps {
  map?: MapEntity | null
  grid?: MapCanvasGridOptions | null
  /** При false контроллер камеры и указателя временно отключается. */
  interactive?: boolean
  className?: string
  ariaLabel?: string
  toolHandlers?: CanvasToolHandlers
  onControllerChange?: (controller: CameraController | null) => void
  onViewChange?: (view: MapCanvasViewChange) => void
  /** Фабрика слоя вызывается один раз после инициализации PixiJS. */
  createLayer?: (context: MapCanvasLayerContext) => MapCanvasLayer | null
}

type CanvasStatus = 'loading' | 'ready' | 'unavailable' | 'error'

function hasWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  return typeof WebGLRenderingContext !== 'undefined'
}

function sceneGridOptions(grid: MapCanvasGridOptions | null): MapSceneGridOptions | null {
  if (!grid) return null
  return {
    stepMeters: grid.stepMeters,
    originX: grid.origin.x,
    originY: grid.origin.y,
  }
}

function applyBackground(app: Application, palette: CanvasPalette): void {
  app.renderer.background.color = rgbaToNumber(palette.background)
  app.renderer.background.alpha = palette.background.a
}

export function MapCanvas({
  map = null,
  grid = null,
  interactive = true,
  className,
  ariaLabel = 'Карта',
  toolHandlers,
  onControllerChange,
  onViewChange,
  createLayer,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const controllerRef = useRef<CameraController | null>(null)
  const mapRef = useRef<MapEntity | null>(map)
  const gridRef = useRef<MapCanvasGridOptions | null>(grid)
  const toolRef = useRef<CanvasToolHandlers>(toolHandlers ?? {})
  const onControllerChangeRef = useRef(onControllerChange)
  const onViewChangeRef = useRef(onViewChange)
  const createLayerRef = useRef(createLayer)
  const [status, setStatus] = useState<CanvasStatus>('loading')

  mapRef.current = map
  gridRef.current = grid
  toolRef.current = toolHandlers ?? {}
  onControllerChangeRef.current = onControllerChange
  onViewChangeRef.current = onViewChange
  createLayerRef.current = createLayer

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let disposed = false
    let app: Application | null = null
    let scene: MapScene | null = null
    let layer: MapCanvasLayer | null = null
    let palette: CanvasPalette | null = null
    let resizeObserver: ResizeObserver | null = null
    let stopThemeObserver: (() => void) | null = null
    let dprMedia: MediaQueryList | null = null
    let handleDprChange: (() => void) | null = null

    setStatus('loading')

    const controller = new CameraController({
      toolHandlers: toolRef.current,
      onCameraChange: (camera, viewport) => {
        onViewChangeRef.current?.({ camera, viewport })
      },
    })
    controllerRef.current = controller
    controller.attach(container)
    controller.setContentBounds(mapRef.current?.bounds ?? null)
    onControllerChangeRef.current?.(controller)

    const readViewport = (): CanvasViewport => ({
      cssWidth: Math.max(0, container.clientWidth),
      cssHeight: Math.max(0, container.clientHeight),
      dpr: typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1,
    })

    const syncSize = () => {
      if (disposed) return
      const viewport = readViewport()
      controller.setViewport(viewport.cssWidth, viewport.cssHeight, viewport.dpr)
      if (app && viewport.cssWidth > 0 && viewport.cssHeight > 0) {
        app.renderer.resize(viewport.cssWidth, viewport.cssHeight, viewport.dpr)
        scene?.markDirty()
      }
    }

    syncSize()

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => syncSize())
      resizeObserver.observe(container)
    }
    window.addEventListener('resize', syncSize)

    const listenForDprChange = () => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
      const dpr = window.devicePixelRatio || 1
      dprMedia = window.matchMedia(`(resolution: ${dpr}dppx)`)
      handleDprChange = () => {
        if (disposed) return
        syncSize()
        listenForDprChange()
      }
      dprMedia.addEventListener?.('change', handleDprChange, { once: true })
    }
    listenForDprChange()

    if (!hasWebGLSupport()) {
      setStatus('unavailable')
    } else {
      const initialize = async () => {
        const nextApp = new Application()
        try {
          const viewport = readViewport()
          await nextApp.init({
            width: Math.max(1, viewport.cssWidth),
            height: Math.max(1, viewport.cssHeight),
            resolution: viewport.dpr,
            autoDensity: true,
            antialias: true,
            autoStart: true,
            preference: 'webgl',
            backgroundAlpha: 0,
          })

          if (disposed) {
            nextApp.destroy(true, { children: true })
            return
          }

          app = nextApp
          const canvas = nextApp.canvas
          canvas.style.display = 'block'
          canvas.style.touchAction = 'none'
          container.appendChild(canvas)

          const measured = readViewport()
          controller.setViewport(measured.cssWidth, measured.cssHeight, measured.dpr)
          nextApp.renderer.resize(
            Math.max(1, measured.cssWidth),
            Math.max(1, measured.cssHeight),
            measured.dpr,
          )

          scene = new MapScene()
          nextApp.stage.addChild(scene.layer)

          palette = readDocumentCanvasPalette()
          applyBackground(nextApp, palette)
          scene.render(
            mapRef.current,
            controller.camera,
            controller.viewport,
            palette,
            sceneGridOptions(gridRef.current),
          )

          const createdLayer =
            createLayerRef.current?.({ app: nextApp, controller }) ?? null
          if (createdLayer) {
            layer = createdLayer
            nextApp.stage.addChild(createdLayer.view)
            createdLayer.render({
              camera: controller.camera,
              viewport: controller.viewport,
              palette,
              map: mapRef.current,
              deltaSeconds: 0,
            })
          }

          stopThemeObserver = observeThemeChanges(() => {
            if (disposed || !app || !scene) return
            const nextPalette = readDocumentCanvasPalette()
            if (palette && palettesEqual(palette, nextPalette)) return
            palette = nextPalette
            applyBackground(app, nextPalette)
            scene.markDirty()
          })

          nextApp.ticker.add(
            (ticker: Ticker) => {
              if (disposed || !scene || !palette) return
              const deltaSeconds = Math.min(Math.max(ticker.deltaMS / 1000, 0), 0.1)
              controller.update(deltaSeconds)
              const camera = controller.camera
              const viewport = controller.viewport
              scene.render(
                mapRef.current,
                camera,
                viewport,
                palette,
                sceneGridOptions(gridRef.current),
              )
              layer?.render({
                camera,
                viewport,
                palette,
                map: mapRef.current,
                deltaSeconds,
              })
            },
            null,
            UPDATE_PRIORITY.HIGH,
          )

          setStatus('ready')
        } catch {
          try {
            nextApp.destroy(true, { children: true })
          } catch {
            // Приложение могло не успеть инициализироваться.
          }
          if (!disposed) {
            setStatus('error')
          }
        }
      }

      void initialize()
    }

    return () => {
      disposed = true
      resizeObserver?.disconnect()
      window.removeEventListener('resize', syncSize)
      if (dprMedia && handleDprChange) {
        dprMedia.removeEventListener('change', handleDprChange)
      }
      dprMedia = null
      handleDprChange = null
      stopThemeObserver?.()
      stopThemeObserver = null
      if (app) {
        if (layer) {
          layer.view.parent?.removeChild(layer.view)
          if (layer.destroy) {
            layer.destroy()
          } else {
            layer.view.destroy({ children: true })
          }
          layer = null
        }
        scene?.destroy()
        scene = null
        app.destroy(true, { children: true })
        app = null
      }
      controller.dispose()
      if (controllerRef.current === controller) {
        controllerRef.current = null
      }
      onControllerChangeRef.current?.(null)
    }
  }, [])

  useEffect(() => {
    mapRef.current = map ?? null
    controllerRef.current?.setContentBounds(map?.bounds ?? null)
  }, [map])

  useEffect(() => {
    controllerRef.current?.setToolHandlers(toolHandlers ?? {})
  }, [toolHandlers])

  useEffect(() => {
    const controller = controllerRef.current
    if (!controller) return
    if (!interactive) {
      controller.detach()
    } else if (containerRef.current) {
      controller.attach(containerRef.current)
    }
  }, [interactive])

  return (
    <div
      ref={containerRef}
      role="application"
      tabIndex={0}
      aria-label={ariaLabel}
      className={cn(
        'relative min-h-0 touch-none select-none overflow-hidden bg-[var(--canvas-background)] outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
      data-canvas-status={status}
    >
      {status === 'loading' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
          Загрузка canvas…
        </div>
      )}
      {status === 'unavailable' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-muted-foreground">
          Canvas недоступен: браузер не поддерживает WebGL.
        </div>
      )}
      {status === 'error' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-destructive">
          Не удалось инициализировать PixiJS canvas.
        </div>
      )}
    </div>
  )
}
