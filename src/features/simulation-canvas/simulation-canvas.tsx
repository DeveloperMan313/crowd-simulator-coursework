import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Agent } from '@/models/group'
import type { MapEntity, MapPoint } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'
import { cn } from '@/lib/utils'
import type { PointLoadState, SelectedAgentDetails } from '@/engine/core'
import type { FlowFieldView } from '@/engine/flow-field-view'
import type { CameraController, CanvasToolHandlers } from '@/renderer/camera-controller'
import {
  MapCanvas,
  type MapCanvasLayer,
  type MapCanvasLayerContext,
  type MapCanvasViewChange,
} from '@/renderer/map-canvas'
import {
  getGroupOccurrencesForPeriod,
  observeSelectedTarget,
  resolveActiveRecord,
  type RecordHistoryEntry,
  type ResolvedActiveRecord,
} from './active-record'
import { createFlowFieldLayer, type FlowFieldLayer } from '@/renderer/flow-field'
import { pickAgentAtWorldPoint, pickMapPointAtWorldPoint } from './geometry'
import {
  describeScheduleRule,
  formatPointLabel,
} from './schedule-format'
import {
  SimulationCompositeLayer,
  type SimulationCompositeLayerData,
} from './simulation-composite-layer'
import { SimulationSceneLayer } from './simulation-layer'
import {
  normalizeSimulationSnapshot,
  type SimulationCanvasSnapshot,
} from './snapshot'

const EMPTY_AGENTS: readonly Agent[] = Object.freeze([])

export interface SimulationCanvasProps {
  /** Карта эксперимента; может отсутствовать до выбора запуска. */
  readonly map?: MapEntity | null
  /**
   * Снимок эксперимента: сообщение Worker, состояние движка либо результат
   * SimulationController.getLastSnapshot(). null — эксперимент ещё не запущен.
   */
  readonly snapshot?: SimulationCanvasSnapshot | null
  readonly onSelectAgent: (id: string | null) => void
  /**
   * Активные участники в порядке привязок расписания и первых N участников
   * группы — том же порядке, что и массивы снимка.
   */
  readonly agents?: readonly Agent[]
  /** Расписание нужно для показа деталей текущей записи выбранного агента. */
  readonly schedule?: ScheduleEntity | null
  /** Состояние общей камеры для внешних слоёв (например, зон аналитики). */
  readonly onViewChange?: (view: MapCanvasViewChange) => void
  /**
   * Адаптер обработчиков указателя: получает базовый выбор агента и может
   * добавить интерактивный слой, делегируя не перехваченные события агенту.
   */
  readonly wrapToolHandlers?: (
    base: CanvasToolHandlers,
  ) => CanvasToolHandlers
  /** Opt-in выбор точки карты ЛКМ; без него поведение плеера не меняется. */
  readonly selectedPointId?: string | null
  readonly onSelectPoint?: (pointId: string | null) => void
  /** Актуальное рассчитанное поле выбранной точки или null, если его нет. */
  readonly flowField?: FlowFieldView | null
  readonly flowFieldEnabled?: boolean
  readonly onFlowFieldEnabledChange?: (enabled: boolean) => void
  readonly flowFieldUnavailableReason?: string | null
  readonly className?: string
  readonly ariaLabel?: string
}

const STATUS_LABELS: Record<SelectedAgentDetails['status'], string> = {
  waiting: 'ожидание',
  moving: 'движение',
  inside: 'в помещении',
  unreachable: 'цель недостижима',
}

const PHASE_LABELS: Record<SelectedAgentDetails['phase'], string> = {
  'on-map': 'на карте',
  inside: 'в помещении',
}

function formatNumber(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '—'
}

function SelectedAgentInfo({
  agent,
  map,
  schedule,
  activeRecord,
}: {
  agent: SelectedAgentDetails
  map: MapEntity | null
  schedule: ScheduleEntity | null
  activeRecord: ResolvedActiveRecord
}) {
  const record = activeRecord.record
  const activeRecordId = activeRecord.recordId
  const isInside = agent.phase === 'inside' && agent.insidePointId !== null
  const destinationPointId =
    record?.destinationPointId ??
    activeRecord.destinationPointId ??
    agent.goalPointId ??
    agent.insidePointId
  const destinationLabel = formatPointLabel(map, destinationPointId)
  const insideLabel = formatPointLabel(map, agent.insidePointId)
  const route = agent.route
  const routePoints = route?.points.length ?? 0
  const routeLength = route?.lengthM ?? null
  const occurrenceIndex = activeRecord.occurrenceIndex

  return (
    <aside
      data-testid="simulation-agent-info"
      data-agent-id={agent.agentId}
      data-agent-group={agent.groupId}
      data-agent-status={agent.status}
      data-record-id={activeRecordId ?? ''}
      data-target-point-id={destinationPointId ?? ''}
      data-route-points={String(routePoints)}
      data-speed={formatNumber(agent.speedMps, 4)}
      className="pointer-events-none absolute top-2 left-2 z-10 w-[min(23rem,calc(100%-1rem))] space-y-1.5 rounded-md border bg-card/92 px-3 py-2 text-xs text-card-foreground shadow-sm backdrop-blur-sm select-none"
    >
      <div className="min-w-0">
        <div className="truncate font-semibold" data-testid="selected-agent-name">
          {agent.fullName || 'Без имени'}
        </div>
        <div className="truncate font-mono text-[11px] text-muted-foreground">
          ID: {agent.agentId} · группа: {agent.groupId}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 tabular-nums">
        <div>Радиус: {formatNumber(agent.radiusM, 3)} м</div>
        <div>Макс. скорость: {formatNumber(agent.maxSpeedMps, 2)} м/с</div>
        <div>Ускорение: {formatNumber(agent.accelerationMps2, 2)} м/с²</div>
        <div>
          Состояние: {PHASE_LABELS[agent.phase]} ({STATUS_LABELS[agent.status]})
        </div>
        <div>
          Позиция: {formatNumber(agent.position.x)};{' '}
          {formatNumber(agent.position.y)} м
        </div>
        <div>
          Скорость: {formatNumber(agent.speedMps)} м/с (
          {formatNumber(agent.velocity.x)}; {formatNumber(agent.velocity.y)})
        </div>
      </div>

      <div className="border-t pt-1.5">
        <div className="font-medium">Маршрут</div>
        <div className="text-muted-foreground tabular-nums">
          {route
            ? `${routePoints} точек · ${formatNumber(routeLength ?? Number.NaN)} м${
                route.status === 'unreachable' ? ' · недостижим' : ''
              }${route.reason ? ` (${route.reason})` : ''}`
            : onMapOrNone(agent.phase)}
        </div>
      </div>

      <div className="border-t pt-1.5" data-testid="selected-agent-record">
        <div className="font-medium">Текущая запись расписания</div>
        {record ? (
          <div className="space-y-0.5 text-muted-foreground">
            <div className="font-mono text-foreground">{record.id}</div>
            <div>Назначение: {formatPointLabel(map, record.destinationPointId)}</div>
            <div>
              Интервал: {record.interval.start}–{record.interval.end} ·{' '}
              {describeScheduleRule(record.rule)}
            </div>
            <div>Цель: {destinationLabel}</div>
          </div>
        ) : activeRecordId ? (
          <div className="space-y-0.5 text-muted-foreground">
            <div className="font-mono text-foreground">{activeRecordId}</div>
            <div>Цель: {destinationLabel}</div>
            <div>
              {occurrenceIndex !== null
                ? `Интервал №${occurrenceIndex + 1}`
                : 'Текущий интервал не указан'}
            </div>
            {!schedule && (
              <div>Детали записи недоступны без переданного расписания.</div>
            )}
          </div>
        ) : isInside ? (
          <div className="text-muted-foreground">
            ID действующей записи не передан снимком.
          </div>
        ) : (
          <div className="text-muted-foreground">Нет активной записи</div>
        )}
        {record && occurrenceIndex !== null && (
          <div className="text-muted-foreground">
            Интервал №{occurrenceIndex + 1}
          </div>
        )}
        {isInside && (
          <div className="mt-1 text-muted-foreground">
            Агент в помещении: {insideLabel}
            {agent.exitRequested ? ' · запрошен выход' : ''}
          </div>
        )}
      </div>
    </aside>
  )
}

function SelectedPointInfo({
  pointId,
  mapPoint,
  livePoint,
  flowFieldAvailable,
  flowFieldChecked,
  flowFieldUnavailableReason,
  onFlowFieldToggle,
}: {
  pointId: string
  mapPoint: MapPoint | null
  livePoint: PointLoadState | null
  flowFieldAvailable: boolean
  flowFieldChecked: boolean
  flowFieldUnavailableReason: string | null
  onFlowFieldToggle: (checked: boolean) => void
}) {
  const name = mapPoint?.name ?? livePoint?.name ?? pointId
  const position = mapPoint?.position ?? livePoint?.position ?? null
  const capacity = livePoint?.capacity ?? mapPoint?.room.capacity ?? 0
  const throughput = livePoint?.throughput ?? mapPoint?.room.throughput ?? 0
  const occupancy = livePoint?.occupancy ?? 0
  const checked = flowFieldAvailable && flowFieldChecked

  return (
    <aside
      data-testid="simulation-point-info"
      data-point-id={pointId}
      data-occupancy={String(occupancy)}
      data-capacity={String(capacity)}
      data-throughput={String(throughput)}
      data-entry-queue={
        livePoint ? String(livePoint.entryQueueLength) : undefined
      }
      data-exit-queue={
        livePoint ? String(livePoint.exitQueueLength) : undefined
      }
      data-x={position ? String(position.x) : ''}
      data-y={position ? String(position.y) : ''}
      data-flow-field-available={flowFieldAvailable ? 'true' : 'false'}
      data-flow-field-checked={checked ? 'true' : 'false'}
      className="pointer-events-auto absolute top-2 left-2 z-10 w-[min(23rem,calc(100%-1rem))] space-y-1.5 rounded-md border bg-card/92 px-3 py-2 text-xs text-card-foreground shadow-sm backdrop-blur-sm select-none"
    >
      <div className="min-w-0">
        <div
          className="truncate font-semibold"
          data-testid="selected-point-name"
        >
          {name}
        </div>
        <div className="truncate font-mono text-[11px] text-muted-foreground">
          ID: {pointId}
        </div>
      </div>

      <div className="grid gap-y-0.5 tabular-nums">
        <div>
          Координаты:{' '}
          {position
            ? `${formatNumber(position.x)}; ${formatNumber(position.y)} м`
            : '—'}
        </div>
        <div>
          Занятость: {occupancy}/{capacity}
        </div>
        <div>
          Пропускная способность: {formatNumber(throughput, 2)} чел/с
        </div>
        {livePoint && (
          <div>
            Очереди: вход {livePoint.entryQueueLength} · выход{' '}
            {livePoint.exitQueueLength}
          </div>
        )}
      </div>

      <div className="border-t pt-1.5">
        <label className="flex items-center gap-1.5 text-xs text-foreground">
          <input
            type="checkbox"
            data-testid="simulation-point-flow-field"
            className="size-3.5 accent-[var(--primary)]"
            checked={checked}
            disabled={!flowFieldAvailable}
            onChange={(event) => onFlowFieldToggle(event.target.checked)}
          />
          <span>Поле потоков</span>
        </label>
        {!flowFieldAvailable && (
          <p
            data-testid="simulation-point-flow-field-unavailable"
            className="mt-1 text-[11px] text-muted-foreground"
          >
            {flowFieldUnavailableReason ??
              'Поле потоков недоступно: для выбранной точки нет рассчитанного поля.'}
          </p>
        )}
      </div>
    </aside>
  )
}

function onMapOrNone(phase: SelectedAgentDetails['phase']): string {
  return phase === 'inside' ? 'Агент в помещении' : 'Маршрут не построен'
}

export function SimulationCanvas({
  map = null,
  snapshot = null,
  onSelectAgent,
  agents = EMPTY_AGENTS,
  schedule = null,
  onViewChange,
  wrapToolHandlers,
  selectedPointId: controlledSelectedPointId,
  onSelectPoint,
  flowField = null,
  flowFieldEnabled: controlledFlowFieldEnabled,
  onFlowFieldEnabledChange,
  flowFieldUnavailableReason = null,
  className,
  ariaLabel = 'Визуализация эксперимента',
}: SimulationCanvasProps) {
  const normalized = normalizeSimulationSnapshot(snapshot)
  const [internalSelectedPointId, setInternalSelectedPointId] = useState<
    string | null
  >(null)
  const [internalFlowFieldEnabled, setInternalFlowFieldEnabled] =
    useState(false)
  const pointSelectionEnabled =
    onSelectPoint !== undefined || controlledSelectedPointId !== undefined
  const selectedPointId = pointSelectionEnabled
    ? controlledSelectedPointId !== undefined
      ? controlledSelectedPointId
      : internalSelectedPointId
    : null

  const frame = normalized.frame
  const selectedAgent = normalized.selectedAgent
  const flowFieldAvailable = pointSelectionEnabled && flowField !== null
  const flowFieldEnabled =
    controlledFlowFieldEnabled !== undefined
      ? controlledFlowFieldEnabled
      : internalFlowFieldEnabled
  const effectiveFlowFieldEnabled =
    pointSelectionEnabled && flowFieldAvailable && flowFieldEnabled
  const desiredFlowField =
    effectiveFlowFieldEnabled && flowField ? flowField : null

  const dataRef = useRef<SimulationCompositeLayerData>({
    frame,
    agents,
    selectedAgent,
    selectedPointId,
    flowField,
    flowFieldEnabled: effectiveFlowFieldEnabled,
  })
  dataRef.current = {
    frame,
    agents,
    selectedAgent,
    selectedPointId,
    flowField,
    flowFieldEnabled: effectiveFlowFieldEnabled,
  }

  const mapRef = useRef<MapEntity | null>(map)
  mapRef.current = map
  const onSelectAgentRef = useRef(onSelectAgent)
  onSelectAgentRef.current = onSelectAgent
  const onSelectPointRef = useRef(onSelectPoint)
  onSelectPointRef.current = onSelectPoint
  const onFlowFieldEnabledChangeRef = useRef(onFlowFieldEnabledChange)
  onFlowFieldEnabledChangeRef.current = onFlowFieldEnabledChange
  const controlledPointIdRef = useRef(controlledSelectedPointId)
  controlledPointIdRef.current = controlledSelectedPointId
  const pointSelectionEnabledRef = useRef(pointSelectionEnabled)
  pointSelectionEnabledRef.current = pointSelectionEnabled
  const controllerRef = useRef<CameraController | null>(null)
  const compositeLayerRef = useRef<SimulationCompositeLayer | null>(null)
  const recordHistoryRef = useRef(new Map<string, RecordHistoryEntry>())

  const setPointSelection = useCallback((pointId: string | null) => {
    if (controlledPointIdRef.current === undefined) {
      setInternalSelectedPointId(pointId)
    }
    onSelectPointRef.current?.(pointId)
  }, [])

  useEffect(() => {
    setInternalSelectedPointId(null)
    setInternalFlowFieldEnabled(false)
  }, [map?.id, frame?.runId, frame?.periodStartMs, frame?.periodEndMs])

  useEffect(() => {
    setInternalFlowFieldEnabled(false)
  }, [selectedPointId])

  useLayoutEffect(() => {
    compositeLayerRef.current?.setField(desiredFlowField)
  }, [desiredFlowField])

  useEffect(
    () => () => {
      compositeLayerRef.current = null
    },
    [],
  )

  const periodStartMs = frame?.periodStartMs
  const periodEndMs = frame?.periodEndMs
  const selectedGroupId = selectedAgent?.groupId
  const occurrences = useMemo(
    () =>
      schedule && selectedGroupId
        ? getGroupOccurrencesForPeriod(
            schedule,
            periodStartMs,
            periodEndMs,
            selectedGroupId,
          )
        : [],
    [schedule, periodStartMs, periodEndMs, selectedGroupId],
  )

  if (!frame) {
    recordHistoryRef.current.clear()
  } else if (selectedAgent) {
    observeSelectedTarget(
      recordHistoryRef.current,
      schedule,
      frame,
      selectedAgent,
    )
  }
  const activeRecord = resolveActiveRecord({
    schedule,
    frame,
    agent: selectedAgent,
    occurrences,
    history: recordHistoryRef.current,
  })

  const agentToolHandlers = useMemo<CanvasToolHandlers>(
    () => ({
      onPointerDown: (event) => {
        if (event.button !== 0) return
        const data = dataRef.current
        const zoom = controllerRef.current?.camera.zoom ?? 1
        const selectedId = pickAgentAtWorldPoint(
          data.agents,
          data.frame,
          event.world,
          zoom,
        )
        if (selectedId !== null) {
          if (pointSelectionEnabledRef.current) setPointSelection(null)
          onSelectAgentRef.current(selectedId)
          return
        }
        if (pointSelectionEnabledRef.current) {
          const pointId = pickMapPointAtWorldPoint(
            mapRef.current,
            event.world,
            zoom,
          )
          setPointSelection(pointId)
          onSelectAgentRef.current(null)
          return
        }
        onSelectAgentRef.current(null)
      },
    }),
    [setPointSelection],
  )

  const toolHandlers = useMemo<CanvasToolHandlers>(
    () =>
      wrapToolHandlers
        ? wrapToolHandlers(agentToolHandlers)
        : agentToolHandlers,
    [agentToolHandlers, wrapToolHandlers],
  )

  const handleControllerChange = useCallback(
    (controller: CameraController | null) => {
      controllerRef.current = controller
    },
    [],
  )

  const createLayer = useCallback(
    (context: MapCanvasLayerContext): MapCanvasLayer => {
      const sceneLayer = new SimulationSceneLayer(
        context.app,
        () => dataRef.current,
      )
      let flowFieldLayer: FlowFieldLayer | null = null
      if (pointSelectionEnabledRef.current) {
        flowFieldLayer = createFlowFieldLayer(context)
        const data = dataRef.current
        flowFieldLayer.setField(
          data.flowFieldEnabled && data.flowField ? data.flowField : null,
        )
      }
      const composite = new SimulationCompositeLayer({
        sceneLayer,
        flowFieldLayer,
        getData: () => dataRef.current,
      })
      compositeLayerRef.current = composite
      return composite
    },
    [],
  )

  const handleFlowFieldToggle = useCallback(
    (next: boolean) => {
      if (!flowFieldAvailable) return
      if (controlledFlowFieldEnabled === undefined) {
        setInternalFlowFieldEnabled(next)
      }
      onFlowFieldEnabledChangeRef.current?.(next)
    },
    [controlledFlowFieldEnabled, flowFieldAvailable],
  )

  const mapPoint = selectedPointId
    ? (map?.points.find((point) => point.id === selectedPointId) ?? null)
    : null
  const livePoint = selectedPointId
    ? (frame?.points.find((point) => point.pointId === selectedPointId) ?? null)
    : null
  const showPointCard =
    pointSelectionEnabled &&
    selectedPointId !== null &&
    (mapPoint !== null || livePoint !== null)

  return (
    <div
      className={cn('relative min-h-0 w-full overflow-hidden', className)}
      data-testid="simulation-canvas"
    >
      <MapCanvas
        map={map}
        className="h-full w-full"
        ariaLabel={ariaLabel}
        toolHandlers={toolHandlers}
        onControllerChange={handleControllerChange}
        onViewChange={onViewChange}
        createLayer={createLayer}
      />
      {showPointCard && selectedPointId !== null ? (
        <SelectedPointInfo
          pointId={selectedPointId}
          mapPoint={mapPoint}
          livePoint={livePoint}
          flowFieldAvailable={flowFieldAvailable}
          flowFieldChecked={effectiveFlowFieldEnabled}
          flowFieldUnavailableReason={flowFieldUnavailableReason}
          onFlowFieldToggle={handleFlowFieldToggle}
        />
      ) : selectedAgent ? (
        <SelectedAgentInfo
          agent={selectedAgent}
          map={map}
          schedule={schedule}
          activeRecord={activeRecord}
        />
      ) : null}
    </div>
  )
}
