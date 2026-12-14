import { describe, expect, it, vi } from 'vitest'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type { Vec2 } from '@/models/common'
import { worldToScreen } from '@/renderer/camera'
import {
  CameraController,
  type CanvasPointerEvent,
  type CanvasToolHandlers,
} from '@/renderer/camera-controller'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import { createZoneToolHandlers } from './tool-handlers'

const view: MapCanvasViewChange = {
  camera: { center: { x: 5, y: 2.5 }, zoom: 10 },
  viewport: { cssWidth: 400, cssHeight: 300, dpr: 1 },
}

const zone: ZoneAnalyticsConfig = {
  id: 'zone-1',
  name: 'Зона 1',
  rect: { x: 0, y: 0, width: 10, height: 5 },
  observationWindow: {
    from: '2026-05-01T09:00',
    to: '2026-05-01T10:00',
  },
}

function makePointerEvent(
  world: Vec2,
  overrides: Partial<CanvasPointerEvent> = {},
): CanvasPointerEvent {
  const screen =
    overrides.screen ?? worldToScreen(world, view.camera, view.viewport)
  return {
    pointerId: 1,
    button: 0,
    buttons: 1,
    clientX: 0,
    clientY: 0,
    screen,
    world,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    originalEvent: {
      defaultPrevented: false,
      preventDefault() {},
    } as unknown as PointerEvent,
    ...overrides,
  }
}

describe('обработчики инструмента зон', () => {
  it('создаёт прямоугольник перетаскиванием в любом направлении', () => {
    let mode: 'select' | 'create' = 'create'
    const onCreateRect = vi.fn()
    const onDraftChange = vi.fn()
    const handlers = createZoneToolHandlers({
      getZones: () => [],
      getSelectedZoneId: () => null,
      getMode: () => mode,
      getView: () => view,
      isEditable: () => true,
      onSelectZone: vi.fn(),
      onCreateRect,
      onUpdateRect: vi.fn(),
      onDraftChange,
    })

    handlers.onPointerDown?.(makePointerEvent({ x: 10, y: 8 }))
    handlers.onPointerMove?.(makePointerEvent({ x: 4, y: 2 }))
    expect(onDraftChange).toHaveBeenLastCalledWith({
      x: 4,
      y: 2,
      width: 6,
      height: 6,
    })
    handlers.onPointerUp?.(makePointerEvent({ x: 4, y: 2 }))
    expect(onCreateRect).toHaveBeenCalledWith({
      x: 4,
      y: 2,
      width: 6,
      height: 6,
    })
    expect(onDraftChange).toHaveBeenLastCalledWith(null)

    mode = 'select'
    handlers.onPointerDown?.(makePointerEvent({ x: 10, y: 8 }))
    expect(onCreateRect).toHaveBeenCalledTimes(1)
  })

  it('отменяет черновик по pointercancel и делегирует не-левые кнопки', () => {
    const onCreateRect = vi.fn()
    const onDraftChange = vi.fn()
    const baseDown = vi.fn()
    const delegate: CanvasToolHandlers = { onPointerDown: baseDown }
    const handlers = createZoneToolHandlers({
      getZones: () => [zone],
      getSelectedZoneId: () => null,
      getMode: () => 'create',
      getView: () => view,
      isEditable: () => true,
      onSelectZone: vi.fn(),
      onCreateRect,
      onUpdateRect: vi.fn(),
      onDraftChange,
      delegate,
    })
    handlers.onPointerDown?.(makePointerEvent({ x: 1, y: 1 }))
    handlers.onPointerCancel?.(makePointerEvent({ x: 3, y: 3 }))
    expect(onCreateRect).not.toHaveBeenCalled()
    expect(onDraftChange).toHaveBeenLastCalledWith(null)

    handlers.onPointerDown?.(
      makePointerEvent({ x: 1, y: 1 }, { button: 2, buttons: 2 }),
    )
    expect(baseDown).toHaveBeenCalledTimes(1)
  })

  it('выбирает верхнюю зону и сбрасывает выбор по пустому месту', () => {
    const onSelectZone = vi.fn()
    const upper = { ...zone, id: 'zone-2', name: 'Верхняя' }
    const handlers = createZoneToolHandlers({
      getZones: () => [zone, upper],
      getSelectedZoneId: () => null,
      getMode: () => 'select',
      getView: () => view,
      isEditable: () => true,
      onSelectZone,
      onCreateRect: vi.fn(),
      onUpdateRect: vi.fn(),
    })
    handlers.onPointerDown?.(makePointerEvent({ x: 2, y: 2 }))
    expect(onSelectZone).toHaveBeenLastCalledWith('zone-2')
    handlers.onPointerDown?.(makePointerEvent({ x: 50, y: 50 }))
    expect(onSelectZone).toHaveBeenLastCalledWith(null)
  })

  it('тянет маркер выбранной зоны через общую камеру и фиксирует новую границу', () => {
    const onUpdateRect = vi.fn()
    const onResizePreview = vi.fn()
    const handlers = createZoneToolHandlers({
      getZones: () => [zone],
      getSelectedZoneId: () => 'zone-1',
      getMode: () => 'select',
      getView: () => view,
      isEditable: () => true,
      onSelectZone: vi.fn(),
      onCreateRect: vi.fn(),
      onUpdateRect,
      onResizePreview,
    })
    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    handlers.onPointerDown?.(
      makePointerEvent({ x: 10, y: 5 }, { screen: seScreen }),
    )
    handlers.onPointerMove?.(makePointerEvent({ x: 12, y: 7 }))
    expect(onResizePreview).toHaveBeenLastCalledWith({
      zoneId: 'zone-1',
      rect: { x: 0, y: 0, width: 12, height: 7 },
    })
    handlers.onPointerUp?.(makePointerEvent({ x: 12, y: 7 }))
    expect(onResizePreview).toHaveBeenLastCalledWith(null)
    expect(onUpdateRect).toHaveBeenCalledWith('zone-1', {
      x: 0,
      y: 0,
      width: 12,
      height: 7,
    })
  })

  it('делегирует клик вне зон и не дублирует down на маркере или выборе зоны', () => {
    const onSelectZone = vi.fn()
    const baseDown = vi.fn()
    const handlers = createZoneToolHandlers({
      getZones: () => [zone],
      getSelectedZoneId: () => 'zone-1',
      getMode: () => 'select',
      getView: () => view,
      isEditable: () => true,
      onSelectZone,
      onCreateRect: vi.fn(),
      onUpdateRect: vi.fn(),
      delegate: { onPointerDown: baseDown },
    })

    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    handlers.onPointerDown?.(
      makePointerEvent({ x: 10, y: 5 }, { screen: seScreen }),
    )
    expect(baseDown).not.toHaveBeenCalled()
    expect(onSelectZone).not.toHaveBeenCalled()
    handlers.onPointerCancel?.(
      makePointerEvent({ x: 10, y: 5 }, { screen: seScreen }),
    )

    handlers.onPointerDown?.(makePointerEvent({ x: 2, y: 2 }))
    expect(onSelectZone).toHaveBeenLastCalledWith('zone-1')
    expect(baseDown).not.toHaveBeenCalled()

    handlers.onPointerDown?.(makePointerEvent({ x: 50, y: 50 }))
    expect(onSelectZone).toHaveBeenLastCalledWith(null)
    expect(baseDown).toHaveBeenCalledTimes(1)
    expect(baseDown).toHaveBeenCalledWith(
      expect.objectContaining({ world: { x: 50, y: 50 } }),
    )
  })

  it('не меняет размер при клике по маркеру без движения и применяет дельту от точки захвата', () => {
    const onUpdateRect = vi.fn()
    const onResizePreview = vi.fn()
    const handlers = createZoneToolHandlers({
      getZones: () => [zone],
      getSelectedZoneId: () => 'zone-1',
      getMode: () => 'select',
      getView: () => view,
      isEditable: () => true,
      onSelectZone: vi.fn(),
      onCreateRect: vi.fn(),
      onUpdateRect,
      onResizePreview,
    })
    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    const insideScreen = { x: seScreen.x - 3, y: seScreen.y }
    const insideWorld = { x: 9.7, y: 5 }

    handlers.onPointerDown?.(
      makePointerEvent(insideWorld, { screen: insideScreen }),
    )
    handlers.onPointerUp?.(
      makePointerEvent(insideWorld, { screen: insideScreen }),
    )
    expect(onUpdateRect).not.toHaveBeenCalled()
    expect(onResizePreview).not.toHaveBeenCalledWith(
      expect.objectContaining({ zoneId: 'zone-1' }),
    )

    handlers.onPointerDown?.(
      makePointerEvent(insideWorld, { screen: insideScreen }),
    )
    handlers.onPointerMove?.(makePointerEvent({ x: 11.7, y: 7 }))
    expect(onResizePreview).toHaveBeenLastCalledWith({
      zoneId: 'zone-1',
      rect: { x: 0, y: 0, width: 12, height: 7 },
    })
    handlers.onPointerUp?.(makePointerEvent({ x: 11.7, y: 7 }))
    expect(onUpdateRect).toHaveBeenCalledWith('zone-1', {
      x: 0,
      y: 0,
      width: 12,
      height: 7,
    })
  })

  it('не пересчитывает дробный и узкий прямоугольник при клике без движения и меняет размер на дельту', () => {
    const fractional: ZoneAnalyticsConfig = {
      ...zone,
      rect: { x: 10.1, y: 0, width: 5.2, height: 2 },
    }
    const onUpdateFractional = vi.fn()
    const onPreviewFractional = vi.fn()
    const fractionalHandlers = createZoneToolHandlers({
      getZones: () => [fractional],
      getSelectedZoneId: () => 'zone-1',
      getMode: () => 'select',
      getView: () => view,
      isEditable: () => true,
      onSelectZone: vi.fn(),
      onCreateRect: vi.fn(),
      onUpdateRect: onUpdateFractional,
      onResizePreview: onPreviewFractional,
    })
    const fractionalSe = worldToScreen(
      { x: 15.3, y: 2 },
      view.camera,
      view.viewport,
    )
    fractionalHandlers.onPointerDown?.(
      makePointerEvent({ x: 15.3, y: 2 }, { screen: fractionalSe }),
    )
    fractionalHandlers.onPointerUp?.(
      makePointerEvent({ x: 15.3, y: 2 }, { screen: fractionalSe }),
    )
    expect(onUpdateFractional).not.toHaveBeenCalled()

    fractionalHandlers.onPointerDown?.(
      makePointerEvent({ x: 15.3, y: 2 }, { screen: fractionalSe }),
    )
    fractionalHandlers.onPointerMove?.(makePointerEvent({ x: 16.3, y: 3 }))
    expect(onPreviewFractional).toHaveBeenLastCalledWith({
      zoneId: 'zone-1',
      rect: { x: 10.1, y: 0, width: 6.2, height: 3 },
    })
    fractionalHandlers.onPointerUp?.(makePointerEvent({ x: 16.3, y: 3 }))
    expect(onUpdateFractional).toHaveBeenCalledWith('zone-1', {
      x: 10.1,
      y: 0,
      width: 6.2,
      height: 3,
    })

    const narrow: ZoneAnalyticsConfig = {
      ...zone,
      rect: { x: 0, y: 0, width: 0.0005, height: 2 },
    }
    const onUpdateNarrow = vi.fn()
    const narrowHandlers = createZoneToolHandlers({
      getZones: () => [narrow],
      getSelectedZoneId: () => 'zone-1',
      getMode: () => 'select',
      getView: () => view,
      isEditable: () => true,
      onSelectZone: vi.fn(),
      onCreateRect: vi.fn(),
      onUpdateRect: onUpdateNarrow,
    })
    const narrowSe = worldToScreen(
      { x: 0.0005, y: 2 },
      view.camera,
      view.viewport,
    )
    narrowHandlers.onPointerDown?.(
      makePointerEvent({ x: 0.0005, y: 2 }, { screen: narrowSe }),
    )
    narrowHandlers.onPointerUp?.(
      makePointerEvent({ x: 0.0005, y: 2 }, { screen: narrowSe }),
    )
    expect(onUpdateNarrow).not.toHaveBeenCalled()

    narrowHandlers.onPointerDown?.(
      makePointerEvent({ x: 0.0005, y: 2 }, { screen: narrowSe }),
    )
    narrowHandlers.onPointerUp?.(
      makePointerEvent({ x: 0.0015, y: 2 }, { screen: narrowSe }),
    )
    expect(onUpdateNarrow).toHaveBeenCalledWith('zone-1', {
      x: 0,
      y: 0,
      width: 0.0015,
      height: 2,
    })
  })

  it('отменяет жест по поколению фазы до коммита, даже если новая фаза редактируема', () => {
    let generation = 0
    const onUpdateRect = vi.fn()
    const handlers = createZoneToolHandlers({
      getZones: () => [zone],
      getSelectedZoneId: () => 'zone-1',
      getMode: () => 'select',
      getView: () => view,
      isEditable: () => true,
      getPhaseGeneration: () => generation,
      onSelectZone: vi.fn(),
      onCreateRect: vi.fn(),
      onUpdateRect,
    })
    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    handlers.onPointerDown?.(
      makePointerEvent({ x: 10, y: 5 }, { screen: seScreen }),
    )
    handlers.onPointerMove?.(makePointerEvent({ x: 12, y: 7 }))
    generation = 1
    handlers.onPointerUp?.(makePointerEvent({ x: 12, y: 7 }))
    expect(onUpdateRect).not.toHaveBeenCalled()

    handlers.onPointerDown?.(
      makePointerEvent({ x: 10, y: 5 }, { screen: seScreen }),
    )
    handlers.onPointerMove?.(makePointerEvent({ x: 11, y: 6 }))
    handlers.onPointerUp?.(makePointerEvent({ x: 11, y: 6 }))
    expect(onUpdateRect).toHaveBeenCalledWith('zone-1', {
      x: 0,
      y: 0,
      width: 11,
      height: 6,
    })
  })

  it('не перехватывает Space+ЛКМ: панорама имеет приоритет над созданием зоны', () => {
    const host = document.createElement('div')
    host.tabIndex = 0
    host.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 800,
        height: 600,
        right: 800,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect
    document.body.appendChild(host)
    const onDraftChange = vi.fn()
    const controllers: CameraController[] = []
    const handlers = createZoneToolHandlers({
      getZones: () => [],
      getSelectedZoneId: () => null,
      getMode: () => 'create',
      getView: () => view,
      isEditable: () => true,
      isPanActive: () => controller.isPanning,
      onSelectZone: vi.fn(),
      onCreateRect: vi.fn(),
      onUpdateRect: vi.fn(),
      onDraftChange,
    })
    const controller = new CameraController({
      viewport: { cssWidth: 800, cssHeight: 600, dpr: 1 },
      camera: { center: { x: 25, y: 25 }, zoom: 2 },
      toolHandlers: handlers,
    })
    controllers.push(controller)
    controller.attach(host)
    const before = controller.camera

    host.dispatchEvent(new Event('pointerenter'))
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Space',
        key: ' ',
        bubbles: true,
        cancelable: true,
      }),
    )
    const down = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerId: 5,
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 150,
    })
    host.dispatchEvent(down)
    host.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        pointerId: 5,
        buttons: 1,
        clientX: 260,
        clientY: 190,
      }),
    )
    host.dispatchEvent(
      new PointerEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        pointerId: 5,
        button: 0,
        buttons: 0,
        clientX: 260,
        clientY: 190,
      }),
    )
    window.dispatchEvent(
      new KeyboardEvent('keyup', {
        code: 'Space',
        key: ' ',
        bubbles: true,
        cancelable: true,
      }),
    )

    expect(down.defaultPrevented).toBe(true)
    expect(onDraftChange).not.toHaveBeenCalled()
    expect(controller.camera.center.x).toBeCloseTo(before.center.x - 60 / before.zoom, 9)
    expect(controller.camera.center.y).toBeCloseTo(before.center.y - 40 / before.zoom, 9)

    for (const item of controllers) item.dispose()
    document.body.innerHTML = ''
  })
})
