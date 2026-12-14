import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ZoneAnalyticsConfig,
  ZoneAnalyticsSummary,
} from '@/engine/analytics'
import type {
  CanvasToolHandlers,
} from '@/renderer/camera-controller'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import type { ZoneRect, ZoneResizePreview } from './geometry'
import {
  canEditZonesInPhase,
  zoneEditRequiresConfirmation,
  type SimulationZonesPhase,
  type ZonePendingAction,
  type ZoneToolMode,
} from './types'
import {
  createZoneConfigFromRect,
  type CreateZoneFromRectOptions,
} from './validation'
import { createZoneToolHandlers } from './tool-handlers'

export const DEFAULT_NEW_ZONE_OBSERVATION_WINDOW = Object.freeze({
  from: '0000-01-01T00:00',
  to: '0000-01-01T00:01',
})

interface PendingZoneActionEntry {
  readonly id: number
  readonly action: ZonePendingAction
  readonly phaseEpoch: number
}

export interface UseZoneInteractionOptions {
  readonly phase: SimulationZonesPhase
  readonly zones: readonly ZoneAnalyticsConfig[]
  readonly selectedZoneId: string | null
  readonly mode: ZoneToolMode
  readonly view: MapCanvasViewChange | null
  readonly currentModelTimeMs: number | null
  readonly defaultObservationWindow?: CreateZoneFromRectOptions['observationWindow']
  readonly createZoneConfig?: (
    rect: ZoneRect,
    context: {
      readonly zones: readonly ZoneAnalyticsConfig[]
      readonly currentModelTimeMs: number | null
    },
  ) => ZoneAnalyticsConfig
  readonly onSelectZone: (zoneId: string | null) => void
  readonly onCreateZone: (
    config: ZoneAnalyticsConfig,
    currentModelTimeMs: number | null,
  ) => void | Promise<void>
  readonly onUpdateZone: (
    config: ZoneAnalyticsConfig,
    currentModelTimeMs: number | null,
  ) => void | Promise<void>
  readonly baseToolHandlers?: CanvasToolHandlers
  readonly isPanActive?: () => boolean
}

export interface UseZoneInteractionResult {
  readonly draftRect: ZoneRect | null
  readonly resizePreview: ZoneResizePreview | null
  readonly pendingAction: ZonePendingAction | null
  readonly toolHandlers: CanvasToolHandlers
  readonly confirmPendingAction: () => void
  readonly cancelPendingAction: () => void
}

/**
 * Связывает инструмент рисования/правки зон с общим canvas.
 * До старта применяет действия сразу; на паузе после старта складывает
 * изменение в pendingAction, чтобы UI запросил подтверждение сброса.
 */
export function useZoneInteraction(
  options: UseZoneInteractionOptions,
): UseZoneInteractionResult {
  const [draftRect, setDraftRect] = useState<ZoneRect | null>(null)
  const [resizePreview, setResizePreview] = useState<ZoneResizePreview | null>(
    null,
  )
  const [pendingState, setPendingState] =
    useState<PendingZoneActionEntry | null>(null)
  const pendingRef = useRef<PendingZoneActionEntry | null>(null)
  const nextPendingIdRef = useRef(0)

  const optionsRef = useRef(options)
  optionsRef.current = options
  const baseRef = useRef<CanvasToolHandlers | undefined>(options.baseToolHandlers)
  baseRef.current = options.baseToolHandlers

  const phase = options.phase
  const editable = canEditZonesInPhase(phase)
  const requiresConfirmation = zoneEditRequiresConfirmation(phase)

  const phaseRef = useRef({ phase, epoch: 0 })
  if (phaseRef.current.phase !== phase) {
    phaseRef.current = {
      phase,
      epoch: phaseRef.current.epoch + 1,
    }
  }

  const stagePendingAction = (
    action: ZonePendingAction,
    phaseEpoch: number,
  ): void => {
    const entry: PendingZoneActionEntry = {
      id: nextPendingIdRef.current + 1,
      action,
      phaseEpoch,
    }
    nextPendingIdRef.current = entry.id
    pendingRef.current = entry
    setPendingState(entry)
  }

  const clearPendingAction = (expectedId?: number): boolean => {
    const current = pendingRef.current
    if (expectedId !== undefined && current?.id !== expectedId) return false
    pendingRef.current = null
    setPendingState(null)
    return true
  }

  const toolHandlers = useMemo(() => {
    const delegate: CanvasToolHandlers = {
      onPointerDown: (event) => baseRef.current?.onPointerDown?.(event),
      onPointerMove: (event) => baseRef.current?.onPointerMove?.(event),
      onPointerUp: (event) => baseRef.current?.onPointerUp?.(event),
      onPointerCancel: (event) => baseRef.current?.onPointerCancel?.(event),
    }

    return createZoneToolHandlers({
      getZones: () => optionsRef.current.zones,
      getSelectedZoneId: () => optionsRef.current.selectedZoneId,
      getMode: () => optionsRef.current.mode,
      getView: () => optionsRef.current.view,
      isEditable: () => canEditZonesInPhase(optionsRef.current.phase),
      getPhaseGeneration: () => phaseRef.current.epoch,
      isPanActive: () => optionsRef.current.isPanActive?.() === true,
      onSelectZone: (zoneId) => optionsRef.current.onSelectZone(zoneId),
      onCreateRect: (rect) => {
        const current = optionsRef.current
        if (!canEditZonesInPhase(current.phase)) return
        const window =
          current.defaultObservationWindow ??
          current.zones[0]?.observationWindow ??
          DEFAULT_NEW_ZONE_OBSERVATION_WINDOW
        const config = current.createZoneConfig
          ? current.createZoneConfig(rect, {
              zones: current.zones,
              currentModelTimeMs: current.currentModelTimeMs,
            })
          : createZoneConfigFromRect(rect, {
              existingZones: current.zones,
              observationWindow: window,
            })
        if (zoneEditRequiresConfirmation(current.phase)) {
          stagePendingAction(
            { kind: 'create', zone: config },
            phaseRef.current.epoch,
          )
          return
        }
        void current.onCreateZone(config, current.currentModelTimeMs)
      },
      onUpdateRect: (zoneId, rect) => {
        const current = optionsRef.current
        if (!canEditZonesInPhase(current.phase)) return
        const zone = current.zones.find((item) => item.id === zoneId)
        if (!zone) return
        const updated: ZoneAnalyticsConfig = {
          ...zone,
          rect: {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          },
        }
        if (zoneEditRequiresConfirmation(current.phase)) {
          stagePendingAction(
            { kind: 'update', zone: updated },
            phaseRef.current.epoch,
          )
          return
        }
        void current.onUpdateZone(updated, current.currentModelTimeMs)
      },
      onDraftChange: setDraftRect,
      onResizePreview: setResizePreview,
      delegate,
    })
  }, [])

  useLayoutEffect(() => {
    toolHandlers.cancelActiveInteraction()
    setDraftRect(null)
    setResizePreview(null)
    clearPendingAction()
  }, [phase, toolHandlers])

  const pendingAction =
    pendingState &&
    pendingState.id === pendingRef.current?.id &&
    pendingState.phaseEpoch === phaseRef.current.epoch &&
    editable &&
    requiresConfirmation
      ? pendingState.action
      : null
  const boundPendingId =
    pendingAction && pendingState ? pendingState.id : null

  const confirmPendingAction = (): void => {
    const expectedId = boundPendingId
    if (expectedId === null) return
    const entry = pendingRef.current
    if (!entry || entry.id !== expectedId) return
    if (entry.phaseEpoch !== phaseRef.current.epoch) return
    const current = optionsRef.current
    if (
      !canEditZonesInPhase(current.phase) ||
      !zoneEditRequiresConfirmation(current.phase)
    ) {
      return
    }
    if (entry.action.kind === 'delete') return
    if (!clearPendingAction(expectedId)) return
    if (entry.action.kind === 'create') {
      void current.onCreateZone(
        entry.action.zone,
        current.currentModelTimeMs,
      )
      return
    }
    void current.onUpdateZone(
      entry.action.zone,
      current.currentModelTimeMs,
    )
  }

  const cancelPendingAction = (): void => {
    const expectedId = boundPendingId
    if (expectedId === null) return
    const entry = pendingRef.current
    if (!entry || entry.id !== expectedId) return
    if (entry.phaseEpoch !== phaseRef.current.epoch) return
    clearPendingAction(expectedId)
  }

  return {
    draftRect,
    resizePreview,
    pendingAction,
    toolHandlers,
    confirmPendingAction,
    cancelPendingAction,
  }
}

/** Удобный индекс сводок по ID зоны. */
export function indexZoneSummaries(
  summaries: readonly ZoneAnalyticsSummary[],
): ReadonlyMap<string, ZoneAnalyticsSummary> {
  const map = new Map<string, ZoneAnalyticsSummary>()
  for (const summary of summaries) {
    map.set(summary.config.id, summary)
  }
  return map
}
