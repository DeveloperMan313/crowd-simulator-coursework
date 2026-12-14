import { act, cleanup, renderHook } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type { Vec2 } from '@/models/common'
import { worldToScreen } from '@/renderer/camera'
import type {
  CanvasPointerEvent,
  CanvasToolHandlers,
} from '@/renderer/camera-controller'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import { useZoneInteraction } from './use-zone-interaction'
import type { SimulationZonesPhase } from './types'

const view: MapCanvasViewChange = {
  camera: { center: { x: 5, y: 2.5 }, zoom: 10 },
  viewport: { cssWidth: 400, cssHeight: 300, dpr: 1 },
}

const zoneA: ZoneAnalyticsConfig = {
  id: 'zone-a',
  name: 'Зона A',
  rect: { x: 0, y: 0, width: 10, height: 5 },
  observationWindow: {
    from: '2026-05-01T09:00',
    to: '2026-05-01T10:00',
  },
}

function makeEvent(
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

function drag(
  handlers: CanvasToolHandlers,
  from: Vec2,
  to: Vec2,
  screen?: Vec2,
): void {
  handlers.onPointerDown?.(makeEvent(from, screen ? { screen } : {}))
  handlers.onPointerMove?.(makeEvent(to))
  handlers.onPointerUp?.(makeEvent(to))
}

afterEach(() => {
  cleanup()
})

describe('крючок интерактивной правки зон', () => {
  it('до старта сразу создаёт зону с окном по умолчанию', () => {
    const onCreateZone = vi.fn()
    const onUpdateZone = vi.fn()
    const { result } = renderHook(() =>
      useZoneInteraction({
        phase: 'setup',
        zones: [],
        selectedZoneId: null,
        mode: 'create',
        view,
        currentModelTimeMs: 1_000,
        defaultObservationWindow: {
          from: '2026-05-01T09:00',
          to: '2026-05-01T09:30',
        },
        onSelectZone: vi.fn(),
        onCreateZone,
        onUpdateZone,
      }),
    )

    act(() => {
      drag(result.current.toolHandlers, { x: 10, y: 8 }, { x: 4, y: 2 })
    })
    expect(onCreateZone).toHaveBeenCalledTimes(1)
    expect(onCreateZone).toHaveBeenCalledWith(
      {
        id: 'zone-1',
        name: 'Зона 1',
        rect: { x: 4, y: 2, width: 6, height: 6 },
        observationWindow: {
          from: '2026-05-01T09:00',
          to: '2026-05-01T09:30',
        },
      },
      1_000,
    )
    expect(result.current.pendingAction).toBeNull()
  })

  it('на паузе откладывает создание до подтверждения и отмена ничего не меняет', () => {
    const onCreateZone = vi.fn()
    const onUpdateZone = vi.fn()
    const { result } = renderHook(() =>
      useZoneInteraction({
        phase: 'paused',
        zones: [zoneA],
        selectedZoneId: null,
        mode: 'create',
        view,
        currentModelTimeMs: 5_000,
        defaultObservationWindow: zoneA.observationWindow,
        onSelectZone: vi.fn(),
        onCreateZone,
        onUpdateZone,
      }),
    )

    act(() => {
      drag(result.current.toolHandlers, { x: 2, y: 2 }, { x: 8, y: 6 })
    })
    expect(onCreateZone).not.toHaveBeenCalled()
    expect(result.current.pendingAction).toMatchObject({
      kind: 'create',
      zone: { id: 'zone-1' },
    })
    act(() => result.current.cancelPendingAction())
    expect(result.current.pendingAction).toBeNull()
    expect(onCreateZone).not.toHaveBeenCalled()

    act(() => {
      drag(result.current.toolHandlers, { x: 2, y: 2 }, { x: 8, y: 6 })
    })
    act(() => result.current.confirmPendingAction())
    expect(result.current.pendingAction).toBeNull()
    expect(onCreateZone).toHaveBeenCalledTimes(1)
    expect(onCreateZone).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'zone-1',
        rect: { x: 2, y: 2, width: 6, height: 4 },
      }),
      5_000,
    )
  })

  it('на паузе правка границ сбрасывает только выбранную зону после подтверждения', () => {
    const zoneB: ZoneAnalyticsConfig = {
      ...zoneA,
      id: 'zone-b',
      name: 'Зона B',
    }
    const onCreateZone = vi.fn()
    const onUpdateZone = vi.fn()
    const { result } = renderHook(() =>
      useZoneInteraction({
        phase: 'paused',
        zones: [zoneA, zoneB],
        selectedZoneId: 'zone-b',
        mode: 'select',
        view,
        currentModelTimeMs: 7_000,
        onSelectZone: vi.fn(),
        onCreateZone,
        onUpdateZone,
      }),
    )
    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    act(() => {
      drag(
        result.current.toolHandlers,
        { x: 10, y: 5 },
        { x: 12, y: 8 },
        seScreen,
      )
    })
    expect(onUpdateZone).not.toHaveBeenCalled()
    expect(result.current.pendingAction).toMatchObject({
      kind: 'update',
      zone: {
        id: 'zone-b',
        rect: { x: 0, y: 0, width: 12, height: 8 },
      },
    })
    act(() => result.current.cancelPendingAction())
    expect(onUpdateZone).not.toHaveBeenCalled()

    act(() => {
      drag(
        result.current.toolHandlers,
        { x: 10, y: 5 },
        { x: 12, y: 8 },
        seScreen,
      )
    })
    act(() => result.current.confirmPendingAction())
    expect(onUpdateZone).toHaveBeenCalledTimes(1)
    expect(onUpdateZone).toHaveBeenCalledWith(
      {
        ...zoneB,
        rect: { x: 0, y: 0, width: 12, height: 8 },
      },
      7_000,
    )
  })

  it('на паузе в режиме выбора передаёт клик вне зон базовому обработчику', () => {
    const basePointerDown = vi.fn()
    const onSelectZone = vi.fn()
    const { result } = renderHook(() =>
      useZoneInteraction({
        phase: 'paused',
        zones: [zoneA],
        selectedZoneId: null,
        mode: 'select',
        view,
        currentModelTimeMs: 2_000,
        onSelectZone,
        onCreateZone: vi.fn(),
        onUpdateZone: vi.fn(),
        baseToolHandlers: { onPointerDown: basePointerDown },
      }),
    )
    act(() => {
      result.current.toolHandlers.onPointerDown?.(
        makeEvent({ x: 20, y: 20 }),
      )
    })
    expect(onSelectZone).toHaveBeenLastCalledWith(null)
    expect(basePointerDown).toHaveBeenCalledTimes(1)

    act(() => {
      result.current.toolHandlers.onPointerDown?.(
        makeEvent({ x: 2, y: 2 }),
      )
    })
    expect(onSelectZone).toHaveBeenLastCalledWith('zone-a')
    expect(basePointerDown).toHaveBeenCalledTimes(1)
  })

  it('прекращает создание при выходе из редактируемой фазы и не коммитит после возврата', () => {
    const onCreateZone = vi.fn()
    const onUpdateZone = vi.fn()
    const { result, rerender } = renderHook(
      ({ phase }: { phase: SimulationZonesPhase }) =>
        useZoneInteraction({
          phase,
          zones: [zoneA],
          selectedZoneId: null,
          mode: 'create',
          view,
          currentModelTimeMs: 5_000,
          onSelectZone: vi.fn(),
          onCreateZone,
          onUpdateZone,
        }),
      { initialProps: { phase: 'paused' as SimulationZonesPhase } },
    )
    act(() => {
      result.current.toolHandlers.onPointerDown?.(makeEvent({ x: 2, y: 2 }))
      result.current.toolHandlers.onPointerMove?.(makeEvent({ x: 8, y: 6 }))
    })
    expect(result.current.draftRect).toEqual({
      x: 2,
      y: 2,
      width: 6,
      height: 4,
    })

    rerender({ phase: 'running' })
    expect(result.current.draftRect).toBeNull()
    act(() => {
      result.current.toolHandlers.onPointerUp?.(makeEvent({ x: 8, y: 6 }))
    })
    expect(onCreateZone).not.toHaveBeenCalled()
    expect(result.current.pendingAction).toBeNull()

    rerender({ phase: 'paused' })
    act(() => {
      result.current.toolHandlers.onPointerUp?.(makeEvent({ x: 8, y: 6 }))
    })
    expect(onCreateZone).not.toHaveBeenCalled()
    expect(result.current.pendingAction).toBeNull()
  })

  it('прекращает изменение границ при выходе из редактируемой фазы', () => {
    const onUpdateZone = vi.fn()
    const { result, rerender } = renderHook(
      ({ phase }: { phase: SimulationZonesPhase }) =>
        useZoneInteraction({
          phase,
          zones: [zoneA],
          selectedZoneId: 'zone-a',
          mode: 'select',
          view,
          currentModelTimeMs: 5_000,
          onSelectZone: vi.fn(),
          onCreateZone: vi.fn(),
          onUpdateZone,
        }),
      { initialProps: { phase: 'paused' as SimulationZonesPhase } },
    )
    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    act(() => {
      result.current.toolHandlers.onPointerDown?.(
        makeEvent({ x: 10, y: 5 }, { screen: seScreen }),
      )
      result.current.toolHandlers.onPointerMove?.(
        makeEvent({ x: 12, y: 8 }),
      )
    })
    expect(result.current.resizePreview).toMatchObject({
      zoneId: 'zone-a',
      rect: { width: 12, height: 8 },
    })

    rerender({ phase: 'running' })
    expect(result.current.resizePreview).toBeNull()
    act(() => {
      result.current.toolHandlers.onPointerUp?.(
        makeEvent({ x: 12, y: 8 }),
      )
    })
    expect(onUpdateZone).not.toHaveBeenCalled()
    expect(result.current.pendingAction).toBeNull()

    rerender({ phase: 'paused' })
    act(() => {
      result.current.toolHandlers.onPointerUp?.(
        makeEvent({ x: 12, y: 8 }),
      )
    })
    expect(onUpdateZone).not.toHaveBeenCalled()
    expect(result.current.pendingAction).toBeNull()
  })

  it('не подтверждает отложенную правку после возобновления и повторной паузы', () => {
    const onCreateZone = vi.fn()
    const onUpdateZone = vi.fn()
    const { result, rerender } = renderHook(
      ({ phase }: { phase: SimulationZonesPhase }) =>
        useZoneInteraction({
          phase,
          zones: [zoneA],
          selectedZoneId: 'zone-a',
          mode: 'select',
          view,
          currentModelTimeMs: 5_000,
          onSelectZone: vi.fn(),
          onCreateZone,
          onUpdateZone,
        }),
      { initialProps: { phase: 'paused' as SimulationZonesPhase } },
    )
    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    act(() => {
      drag(
        result.current.toolHandlers,
        { x: 10, y: 5 },
        { x: 12, y: 8 },
        seScreen,
      )
    })
    expect(result.current.pendingAction?.kind).toBe('update')

    rerender({ phase: 'running' })
    expect(result.current.pendingAction).toBeNull()
    rerender({ phase: 'paused' })
    expect(result.current.pendingAction).toBeNull()
    act(() => {
      result.current.confirmPendingAction()
    })
    expect(onUpdateZone).not.toHaveBeenCalled()
    expect(onCreateZone).not.toHaveBeenCalled()
  })

  it('не предлагает подтверждение при клике без движения по дробному и узкому маркеру', () => {
    for (const rect of [
      { x: 10.1, y: 0, width: 5.2, height: 2 },
      { x: 0, y: 0, width: 0.0005, height: 2 },
    ]) {
      const zone = { ...zoneA, rect }
      const onUpdateZone = vi.fn()
      const { result, unmount } = renderHook(() =>
        useZoneInteraction({
          phase: 'paused',
          zones: [zone],
          selectedZoneId: 'zone-a',
          mode: 'select',
          view,
          currentModelTimeMs: 5_000,
          onSelectZone: vi.fn(),
          onCreateZone: vi.fn(),
          onUpdateZone,
        }),
      )
      const seScreen = worldToScreen(
        { x: rect.x + rect.width, y: rect.y + rect.height },
        view.camera,
        view.viewport,
      )
      const seWorld = { x: rect.x + rect.width, y: rect.y + rect.height }
      act(() => {
        result.current.toolHandlers.onPointerDown?.(
          makeEvent(seWorld, { screen: seScreen }),
        )
        result.current.toolHandlers.onPointerUp?.(
          makeEvent(seWorld, { screen: seScreen }),
        )
      })
      expect(result.current.pendingAction).toBeNull()
      expect(onUpdateZone).not.toHaveBeenCalled()
      unmount()
    }
  })

  it('не коммитит resize в layout-эффекте перехода paused → setup', () => {
    const onUpdateZone = vi.fn()
    let emitPointerUp = false
    const { result, rerender } = renderHook(
      ({ phase }: { phase: SimulationZonesPhase }) => {
        const api = useZoneInteraction({
          phase,
          zones: [zoneA],
          selectedZoneId: 'zone-a',
          mode: 'select',
          view,
          currentModelTimeMs: 5_000,
          onSelectZone: vi.fn(),
          onCreateZone: vi.fn(),
          onUpdateZone,
        })
        useLayoutEffect(() => {
          if (phase === 'setup' && emitPointerUp) {
            emitPointerUp = false
            api.toolHandlers.onPointerUp?.(makeEvent({ x: 12, y: 8 }))
          }
        }, [phase, api.toolHandlers])
        return api
      },
      { initialProps: { phase: 'paused' as SimulationZonesPhase } },
    )
    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    act(() => {
      result.current.toolHandlers.onPointerDown?.(
        makeEvent({ x: 10, y: 5 }, { screen: seScreen }),
      )
      result.current.toolHandlers.onPointerMove?.(
        makeEvent({ x: 12, y: 8 }),
      )
    })
    expect(result.current.resizePreview?.rect.width).toBe(12)
    emitPointerUp = true
    rerender({ phase: 'setup' })
    expect(onUpdateZone).not.toHaveBeenCalled()
    expect(result.current.pendingAction).toBeNull()
    expect(result.current.resizePreview).toBeNull()
  })

  it('старые confirm/cancel после повторной паузы не применяют и не очищают новое действие', () => {
    const onUpdateZone = vi.fn()
    const { result, rerender } = renderHook(
      ({ phase }: { phase: SimulationZonesPhase }) =>
        useZoneInteraction({
          phase,
          zones: [zoneA],
          selectedZoneId: 'zone-a',
          mode: 'select',
          view,
          currentModelTimeMs: 5_000,
          onSelectZone: vi.fn(),
          onCreateZone: vi.fn(),
          onUpdateZone,
        }),
      { initialProps: { phase: 'paused' as SimulationZonesPhase } },
    )
    const seScreen = worldToScreen(
      { x: 10, y: 5 },
      view.camera,
      view.viewport,
    )
    act(() => {
      drag(
        result.current.toolHandlers,
        { x: 10, y: 5 },
        { x: 12, y: 8 },
        seScreen,
      )
    })
    expect(result.current.pendingAction?.zone.rect.width).toBe(12)
    const oldConfirm = result.current.confirmPendingAction
    const oldCancel = result.current.cancelPendingAction

    rerender({ phase: 'running' })
    rerender({ phase: 'paused' })
    expect(result.current.pendingAction).toBeNull()

    act(() => {
      drag(
        result.current.toolHandlers,
        { x: 10, y: 5 },
        { x: 13, y: 8 },
        seScreen,
      )
    })
    expect(result.current.pendingAction?.zone.rect.width).toBe(13)

    act(() => {
      oldConfirm()
      oldCancel()
    })
    expect(onUpdateZone).not.toHaveBeenCalled()
    expect(result.current.pendingAction?.zone.rect.width).toBe(13)

    act(() => {
      result.current.confirmPendingAction()
    })
    expect(onUpdateZone).toHaveBeenCalledTimes(1)
    expect(onUpdateZone).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'zone-a',
        rect: { x: 0, y: 0, width: 13, height: 8 },
      }),
      5_000,
    )
  })

  it('во время движения не редактирует зоны и передаёт события базовым обработчикам', () => {
    const basePointerDown = vi.fn()
    const onCreateZone = vi.fn()
    const { result } = renderHook(() =>
      useZoneInteraction({
        phase: 'running',
        zones: [zoneA],
        selectedZoneId: null,
        mode: 'create',
        view,
        currentModelTimeMs: 2_000,
        onSelectZone: vi.fn(),
        onCreateZone,
        onUpdateZone: vi.fn(),
        baseToolHandlers: { onPointerDown: basePointerDown },
      }),
    )
    act(() => {
      result.current.toolHandlers.onPointerDown?.(
        makeEvent({ x: 1, y: 1 }),
      )
    })
    expect(onCreateZone).not.toHaveBeenCalled()
    expect(result.current.draftRect).toBeNull()
    expect(basePointerDown).toHaveBeenCalledTimes(1)
  })
})
