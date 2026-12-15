import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createSimulationLaunchSnapshot,
  DEFAULT_RECORDING_INTERVAL_SECONDS,
  SIMULATION_SPEEDS,
  validateSimulationLaunch,
  type SimulationLaunchInput,
  type SimulationLaunchIssue,
  type SimulationLaunchSnapshot,
  type SimulationLaunchValidation,
  type SimulationRunStatus,
  type SimulationSpeed,
} from '@/engine/core'
import type {
  ZoneAnalyticsConfig,
  ZoneAnalyticsSummary,
} from '@/engine/analytics'
import type {
  SimulationController,
  SimulationControllerSnapshotView,
} from '@/engine/worker'
import {
  getFlowFieldViewField,
  useFlowFieldView,
} from '@/engine/flow-field-view'
import type { Diagnostic } from '@/models/diagnostics'
import type { FormatIssue } from '@/models/documents'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import {
  DEFAULT_PATH_TIME_MARGIN,
  type ExperimentPeriod,
  type ScheduleEntity,
} from '@/models/schedule'
import {
  formatLocalDateTime,
  tryParseLocalDateTime,
} from '@/models/time'
import type {
  ImportConflict,
  ImportResult,
  LocalRepository,
  StorageDiagnostic,
} from '@/storage/repository'
import type { CanvasToolHandlers } from '@/renderer/camera-controller'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import {
  DEFAULT_NEW_ZONE_OBSERVATION_WINDOW,
  useZoneInteraction,
  zonesPhaseFromRunStatus,
  type SimulationZonesPhase,
  type ZoneToolMode,
} from '@/features/simulation-zones'
import { flattenScheduleAgentMembers } from './simulation-agents'
import { simulationResearchCsv } from './simulation-research-csv'
import {
  conflictReasonMessage,
  createDefaultSimulationRepository,
  downloadAnalyticsJson,
  downloadBinaryFile,
  downloadRecordingFile,
  loadSimulationData,
  parseSimulationImportJson,
  simulationAnalyticsFileName,
  simulationRecordingFileName,
  simulationResearchFileName,
} from './simulation-documents'
import {
  createDefaultSettingsDraft,
  parseModelSettingsDraft,
  type ModelSettingKey,
  type ModelSettingsDraft,
} from './simulation-settings'
import { useSimulationController } from './use-simulation-controller'

export interface SimulationNotice {
  readonly tone: 'info' | 'success' | 'warning' | 'error'
  readonly message: string
  readonly issues?: readonly (FormatIssue | SimulationLaunchIssue)[]
  readonly diagnostics?: readonly Diagnostic[]
}

export interface UseSimulationWorkspaceOptions {
  readonly repository?: LocalRepository
  readonly createController?: () => SimulationController
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'неизвестная ошибка'
}

function parseRecordingIntervalInput(value: string): number {
  if (value.trim() === '') return Number.NaN
  return Number(value)
}

function sameZoneConfig(a: ZoneAnalyticsConfig, b: ZoneAnalyticsConfig): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.rect.x === b.rect.x &&
    a.rect.y === b.rect.y &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height &&
    a.observationWindow.from === b.observationWindow.from &&
    a.observationWindow.to === b.observationWindow.to
  )
}

export function useSimulationWorkspace(
  options: UseSimulationWorkspaceOptions = {},
) {
  const [repository] = useState(
    () => options.repository ?? createDefaultSimulationRepository(),
  )
  const {
    controller,
    controllerRef,
    state: controllerState,
    creationError,
    refreshState,
  } = useSimulationController({ createController: options.createController })

  const [storedMaps, setStoredMaps] = useState<MapEntity[]>([])
  const [storedSchedules, setStoredSchedules] = useState<ScheduleEntity[]>([])
  const [storedGroups, setStoredGroups] = useState<GroupEntity[]>([])
  const [storageDiagnostics, setStorageDiagnostics] = useState<
    StorageDiagnostic[]
  >([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selectedMapId, setSelectedMapId] = useState('')
  const [selectedScheduleId, setSelectedScheduleId] = useState('')
  const [periodStart, setPeriodStart] = useState('')
  const [periodEnd, setPeriodEnd] = useState('')
  const [settingsDraft, setSettingsDraft] = useState<ModelSettingsDraft>(() =>
    createDefaultSettingsDraft(DEFAULT_PATH_TIME_MARGIN),
  )
  const [renderEnabled, setRenderEnabled] = useState(true)
  const [recordingIntervalDraft, setRecordingIntervalDraft] = useState(
    String(DEFAULT_RECORDING_INTERVAL_SECONDS),
  )
  const [setupZones, setSetupZones] = useState<readonly ZoneAnalyticsConfig[]>(
    [],
  )
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null)
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null)
  const [zoneMode, setZoneMode] = useState<ZoneToolMode>('select')
  const [canvasView, setCanvasView] = useState<MapCanvasViewChange | null>(null)
  const [zoneBusy, setZoneBusy] = useState(false)
  const [activeSession, setActiveSession] =
    useState<SimulationLaunchSnapshot | null>(null)
  const [speed, setSpeedState] = useState<SimulationSpeed>(1)
  const [notice, setNotice] = useState<SimulationNotice | null>(null)
  const [pendingConflict, setPendingConflict] =
    useState<ImportConflict | null>(null)
  const [resetDialogOpen, setResetDialogOpen] = useState(false)
  const [resetSaveError, setResetSaveError] = useState<string | null>(null)
  const [resetSavedMessage, setResetSavedMessage] = useState<string | null>(
    null,
  )
  const [actionPending, setActionPending] = useState<string | null>(null)

  const activeSessionRef = useRef<SimulationLaunchSnapshot | null>(null)
  activeSessionRef.current = activeSession
  const mountedRef = useRef(true)
  const refreshCounterRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const refreshData = useCallback(async () => {
    const requestId = ++refreshCounterRef.current
    setLoading(true)
    try {
      const snapshot = await loadSimulationData(repository)
      if (mountedRef.current && requestId === refreshCounterRef.current) {
        setStoredMaps(snapshot.maps)
        setStoredSchedules(snapshot.schedules)
        setStoredGroups(snapshot.groups)
        setStorageDiagnostics(snapshot.diagnostics)
      }
      return snapshot
    } catch (error) {
      if (mountedRef.current && requestId === refreshCounterRef.current) {
        setStorageDiagnostics([])
        setNotice({
          tone: 'error',
          message: `Не удалось прочитать локальное хранилище: ${errorMessage(error)}`,
        })
      }
      return null
    } finally {
      if (mountedRef.current && requestId === refreshCounterRef.current) {
        setLoading(false)
      }
    }
  }, [repository])

  useEffect(() => {
    void refreshData()
  }, [refreshData])

  useEffect(() => {
    if (!selectedMapId) return
    if (!storedMaps.some((map) => map.id === selectedMapId)) {
      setSelectedMapId('')
      setSelectedScheduleId('')
      setPeriodStart('')
      setPeriodEnd('')
    }
  }, [storedMaps, selectedMapId])

  useEffect(() => {
    if (!selectedScheduleId) return
    const schedule = storedSchedules.find(
      (item) => item.id === selectedScheduleId,
    )
    if (!schedule || schedule.mapId !== selectedMapId) {
      setSelectedScheduleId('')
      setPeriodStart('')
      setPeriodEnd('')
    }
  }, [storedSchedules, selectedScheduleId, selectedMapId])

  useEffect(() => {
    if (!activeSession) return
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [activeSession])

  const selectedMap =
    storedMaps.find((map) => map.id === selectedMapId) ?? null
  const schedulesForMap = useMemo(
    () => storedSchedules.filter((schedule) => schedule.mapId === selectedMapId),
    [storedSchedules, selectedMapId],
  )
  const selectedSchedule =
    schedulesForMap.find((schedule) => schedule.id === selectedScheduleId) ??
    null

  const parsedSettings = useMemo(
    () => parseModelSettingsDraft(settingsDraft),
    [settingsDraft],
  )
  const recordingIntervalSeconds = useMemo(
    () => parseRecordingIntervalInput(recordingIntervalDraft),
    [recordingIntervalDraft],
  )

  const launchInput = useMemo<SimulationLaunchInput | null>(() => {
    if (!selectedMap || !selectedSchedule) return null
    return {
      map: selectedMap,
      groups: storedGroups,
      schedule: selectedSchedule,
      period: { start: periodStart, end: periodEnd },
      settings: parsedSettings,
      renderEnabled,
      recordingIntervalSeconds,
      zones: setupZones,
    }
  }, [
    selectedMap,
    selectedSchedule,
    storedGroups,
    periodStart,
    periodEnd,
    parsedSettings,
    renderEnabled,
    recordingIntervalSeconds,
    setupZones,
  ])

  const validation = useMemo<SimulationLaunchValidation | null>(
    () => (launchInput ? validateSimulationLaunch(launchInput) : null),
    [launchInput],
  )

  const missingGroupIds = validation?.missingGroupIds ?? []
  const isExperimentActive = activeSession !== null
  const status: SimulationRunStatus = activeSession
    ? (controllerState?.status ?? 'preparing')
    : 'idle'

  const liveSnapshot =
    activeSession &&
    controllerState?.lastSnapshot &&
    controllerState.lastSnapshot.runId === controllerState.runId
      ? controllerState.lastSnapshot
      : null

  const snapshotView: SimulationControllerSnapshotView | null =
    activeSession && controller && liveSnapshot
      ? controller.getLastSnapshot()
      : null

  const canvasMap = activeSession?.map ?? selectedMap
  const canvasAgents = useMemo(
    () =>
      activeSession
        ? flattenScheduleAgentMembers({
            map: activeSession.map,
            schedule: activeSession.schedule,
            groups: activeSession.groups,
          })
        : flattenScheduleAgentMembers({
            map: selectedMap,
            schedule: selectedSchedule,
            groups: storedGroups,
          }),
    [activeSession, selectedMap, selectedSchedule, storedGroups],
  )

  const flowFieldView = useFlowFieldView(canvasMap, selectedPointId)
  useEffect(() => {
    setSelectedPointId(null)
  }, [canvasMap?.id, activeSession])

  const requestedFlowFieldsRef = useRef(new Set<string>())
  const selectedFlowFieldMeta =
    selectedPointId && canvasMap
      ? getFlowFieldViewField(canvasMap, selectedPointId)
      : null
  const selectedFlowFieldStatus = selectedFlowFieldMeta?.directionsStatus ?? null
  const controllerRunId = controllerState?.runId ?? null
  const canvasMapId = canvasMap?.id ?? null
  useEffect(() => {
    const activeController = controller
    if (
      !activeController ||
      !activeSession ||
      !selectedPointId ||
      !controllerRunId ||
      selectedFlowFieldStatus !== 'deferred'
    ) {
      return
    }
    const requestKey = `${controllerRunId}:${canvasMapId ?? ''}:${selectedPointId}`
    if (requestedFlowFieldsRef.current.has(requestKey)) return
    requestedFlowFieldsRef.current.add(requestKey)
    void activeController
      .requestFlowField(selectedPointId)
      .then((result) => {
        if (!result.ok) {
          requestedFlowFieldsRef.current.delete(requestKey)
        }
      })
      .catch(() => {
        requestedFlowFieldsRef.current.delete(requestKey)
      })
  }, [
    controller,
    controllerRunId,
    activeSession,
    selectedPointId,
    canvasMapId,
    selectedFlowFieldStatus,
  ])

  const selectedPointForFlowField = selectedPointId
    ? (canvasMap?.points.find((point) => point.id === selectedPointId) ?? null)
    : null
  const flowFieldUnavailableReason =
    !selectedPointId || flowFieldView
      ? null
      : !canvasMap
        ? 'Поле потоков недоступно: карта не выбрана.'
        : !activeSession
          ? 'Поле потоков недоступно: эксперимент ещё не запущен.'
          : status === 'preparing'
            ? 'Поле потоков недоступно: поле ещё рассчитывается.'
            : !selectedPointForFlowField
              ? 'Поле потоков недоступно: выбранная точка отсутствует на карте.'
              : selectedFlowFieldMeta?.status === 'unreachable'
                ? 'Поле потоков недоступно: цель недостижима.'
                : selectedFlowFieldStatus === 'deferred'
                  ? 'Поле потоков недоступно: поле ещё загружается.'
                  : 'Поле потоков недоступно: для выбранной точки нет рассчитанного поля.'

  const totalSteps = useMemo(() => {
    if (!activeSession) return 0
    const startMs = tryParseLocalDateTime(activeSession.period.start)
    const endMs = tryParseLocalDateTime(activeSession.period.end)
    if (startMs === null || endMs === null || endMs <= startMs) return 0
    const stepMs = activeSession.appliedSettings.stepSeconds * 1000
    if (!Number.isFinite(stepMs) || stepMs <= 0) return 0
    return Math.max(0, Math.floor((endMs - startMs) / stepMs + 1e-9))
  }, [activeSession])

  const modelStep = liveSnapshot?.step ?? 0
  const modelProgressFraction =
    totalSteps > 0 ? Math.min(1, modelStep / totalSteps) : 0
  const periodStartMs = activeSession
    ? tryParseLocalDateTime(activeSession.period.start)
    : null
  const modelTimeMs = liveSnapshot?.modelTimeMs ?? periodStartMs
  const modelTimeLabel =
    modelTimeMs !== null && Number.isFinite(modelTimeMs)
      ? formatLocalDateTime(modelTimeMs)
      : '—'
  const elapsedSeconds = liveSnapshot?.elapsedSeconds ?? 0
  const preparationProgress = activeSession
    ? (controllerState?.progress ?? null)
    : null
  const unreachableAgentCount = liveSnapshot?.unreachableCount ?? 0
  const unreachableGoalIds = activeSession
    ? (controllerState?.unreachableGoalIds ?? [])
    : []
  const unreachableGoalCount = activeSession
    ? (liveSnapshot?.unreachableGoalCount ?? unreachableGoalIds.length)
    : 0
  const engineError = activeSession ? (controllerState?.error ?? null) : null
  const visualizationDisabled = Boolean(
    activeSession && !activeSession.renderEnabled,
  )
  const appliedSettings = activeSession?.appliedSettings ?? null
  const analyticsView =
    activeSession &&
    controllerState?.analytics &&
    controllerState.analytics.runId === controllerState.runId
      ? controllerState.analytics
      : null
  const zones = activeSession
    ? (analyticsView?.zones ?? activeSession.zones ?? setupZones)
    : setupZones
  const zoneSummaries: readonly ZoneAnalyticsSummary[] =
    analyticsView?.summaries ?? []
  const zonesPhase: SimulationZonesPhase = activeSession
    ? zonesPhaseFromRunStatus(status)
    : 'setup'
  const analyticsModelTimeMs = activeSession
    ? (analyticsView?.modelTimeMs ?? modelTimeMs)
    : modelTimeMs
  const recordingIntervalApplied =
    activeSession?.recordingIntervalSeconds ??
    controllerState?.recordingIntervalSeconds ??
    DEFAULT_RECORDING_INTERVAL_SECONDS
  const canLaunch = Boolean(
    controller &&
      launchInput &&
      validation?.ready &&
      missingGroupIds.length === 0 &&
      actionPending === null &&
      !busy,
  )

  const dismissNotice = useCallback(() => setNotice(null), [])

  const applyScheduleDefaults = useCallback((schedule: ScheduleEntity) => {
    setPeriodStart(schedule.experiment.start)
    setPeriodEnd(schedule.experiment.end)
    const margin = schedule.settings?.pathTimeMargin ?? DEFAULT_PATH_TIME_MARGIN
    setSettingsDraft((previous) => ({
      ...previous,
      pathTimeMargin: String(margin),
    }))
  }, [])

  const selectMap = useCallback(
    (mapId: string) => {
      if (activeSessionRef.current) return
      setSelectedPointId(null)
      setSelectedMapId(mapId)
      setSelectedScheduleId('')
      setPeriodStart('')
      setPeriodEnd('')
    },
    [],
  )

  const selectSchedule = useCallback(
    (scheduleId: string) => {
      if (activeSessionRef.current) return
      setSelectedScheduleId(scheduleId)
      const schedule = storedSchedules.find(
        (item) => item.id === scheduleId && item.mapId === selectedMapId,
      )
      if (schedule) {
        applyScheduleDefaults(schedule)
      } else {
        setPeriodStart('')
        setPeriodEnd('')
      }
    },
    [storedSchedules, selectedMapId, applyScheduleDefaults],
  )

  const resetPeriodToSchedule = useCallback(() => {
    if (activeSessionRef.current || !selectedSchedule) return
    setPeriodStart(selectedSchedule.experiment.start)
    setPeriodEnd(selectedSchedule.experiment.end)
  }, [selectedSchedule])

  const setPeriod = useCallback(
    (field: keyof ExperimentPeriod, value: string) => {
      if (activeSessionRef.current) return
      if (field === 'start') setPeriodStart(value)
      else setPeriodEnd(value)
    },
    [],
  )

  const updateSetting = useCallback(
    (key: ModelSettingKey, value: string) => {
      if (activeSessionRef.current) return
      setSettingsDraft((previous) => ({ ...previous, [key]: value }))
    },
    [],
  )

  const setRenderEnabledSafe = useCallback((enabled: boolean) => {
    if (activeSessionRef.current) return
    setRenderEnabled(enabled)
  }, [])

  const updateRecordingInterval = useCallback((value: string) => {
    if (activeSessionRef.current) return
    setRecordingIntervalDraft(value)
  }, [])

  const upsertSetupZone = useCallback((config: ZoneAnalyticsConfig) => {
    setSetupZones((previous) => {
      const index = previous.findIndex((zone) => zone.id === config.id)
      if (index === -1) return [...previous, config]
      if (sameZoneConfig(previous[index]!, config)) return previous
      const next = [...previous]
      next[index] = config
      return next
    })
    setSelectedZoneId(config.id)
  }, [])

  const removeSetupZone = useCallback((zoneId: string) => {
    setSetupZones((previous) => previous.filter((zone) => zone.id !== zoneId))
    setSelectedZoneId((current) => (current === zoneId ? null : current))
  }, [])

  const upsertZone = useCallback(
    async (
      config: ZoneAnalyticsConfig,
      _currentModelTimeMs: number | null,
    ): Promise<void> => {
      if (!activeSessionRef.current) {
        upsertSetupZone(config)
        setZoneMode('select')
        return
      }
      const activeController = controller
      if (!activeController || status !== 'paused') {
        setNotice({
          tone: 'warning',
          message: 'Редактирование зон доступно только на паузе',
        })
        return
      }
      setZoneBusy(true)
      try {
        const result = await activeController.upsertZone(config)
        if (!mountedRef.current || controllerRef.current !== activeController) {
          return
        }
        if (!result.ok) {
          setNotice({
            tone: 'error',
            message: result.message ?? 'Не удалось изменить зону',
          })
          return
        }
        setSelectedZoneId(config.id)
        setZoneMode('select')
        refreshState()
      } catch (error) {
        if (
          mountedRef.current &&
          controllerRef.current === activeController
        ) {
          setNotice({
            tone: 'error',
            message: `Не удалось изменить зону: ${errorMessage(error)}`,
          })
        }
      } finally {
        if (mountedRef.current && controllerRef.current === activeController) {
          setZoneBusy(false)
        }
      }
    },
    [controller, controllerRef, status, refreshState, upsertSetupZone],
  )

  const deleteZone = useCallback(
    async (
      zoneId: string,
      _currentModelTimeMs: number | null,
    ): Promise<void> => {
      if (!activeSessionRef.current) {
        removeSetupZone(zoneId)
        return
      }
      const activeController = controller
      if (!activeController || status !== 'paused') {
        setNotice({
          tone: 'warning',
          message: 'Удаление зон доступно только на паузе',
        })
        return
      }
      setZoneBusy(true)
      try {
        const result = await activeController.deleteZone(zoneId)
        if (!mountedRef.current || controllerRef.current !== activeController) {
          return
        }
        if (!result.ok) {
          setNotice({
            tone: 'error',
            message: result.message ?? 'Не удалось удалить зону',
          })
          return
        }
        setSelectedZoneId((current) => (current === zoneId ? null : current))
        refreshState()
      } catch (error) {
        if (
          mountedRef.current &&
          controllerRef.current === activeController
        ) {
          setNotice({
            tone: 'error',
            message: `Не удалось удалить зону: ${errorMessage(error)}`,
          })
        }
      } finally {
        if (mountedRef.current && controllerRef.current === activeController) {
          setZoneBusy(false)
        }
      }
    },
    [controller, controllerRef, status, refreshState, removeSetupZone],
  )

  const exportRecordingFile = useCallback(
    async (): Promise<
      | {
          readonly ok: true
          readonly fileName: string
          readonly snapshotCount: number
          readonly intervalSeconds: number
          readonly finalized: boolean
        }
      | { readonly ok: false; readonly message: string }
    > => {
      const activeController = controllerRef.current
      const session = activeSessionRef.current
      if (!activeController || !session) {
        return { ok: false, message: 'Нет активного эксперимента' }
      }
      try {
        const result = await activeController.exportRecording()
        if (!mountedRef.current || controllerRef.current !== activeController) {
          return { ok: false, message: 'Контроллер эксперимента остановлен' }
        }
        if (!result.ok) {
          return {
            ok: false,
            message:
              result.message ??
              'Экспорт записи доступен на паузе или после завершения',
          }
        }
        const fileName = simulationRecordingFileName(session.schedule.id)
        try {
          downloadRecordingFile(fileName, result.bytes)
        } catch (error) {
          return {
            ok: false,
            message: `Не удалось скачать файл записи: ${errorMessage(error)}`,
          }
        }
        return {
          ok: true,
          fileName,
          snapshotCount: result.snapshotCount,
          intervalSeconds: result.intervalSeconds,
          finalized: result.finalized,
        }
      } catch (error) {
        return {
          ok: false,
          message: `Не удалось экспортировать запись: ${errorMessage(error)}`,
        }
      }
    },
    [controllerRef],
  )

  const downloadCurrentRecording = useCallback(async (): Promise<void> => {
    setActionPending('recording')
    try {
      const outcome = await exportRecordingFile()
      if (!mountedRef.current) return
      if (!outcome.ok) {
        setNotice({ tone: 'error', message: outcome.message })
        return
      }
      setNotice({
        tone: 'success',
        message: `Запись .crowdrec сохранена: ${outcome.fileName} (${outcome.snapshotCount} снимков, интервал ${outcome.intervalSeconds} с, ${outcome.finalized ? 'финальная' : 'промежуточная'})`,
      })
    } finally {
      if (mountedRef.current) setActionPending(null)
    }
  }, [exportRecordingFile])

  const exportAnalytics = useCallback(async (): Promise<void> => {
    const activeController = controllerRef.current
    const session = activeSessionRef.current
    if (!activeController || !session) {
      setNotice({ tone: 'warning', message: 'Нет активного эксперимента' })
      return
    }
    setActionPending('analytics')
    try {
      const result = await activeController.requestAnalyticsReport()
      if (!mountedRef.current || controllerRef.current !== activeController) {
        return
      }
      if (!result.ok) {
        setNotice({
          tone: 'error',
          message:
            result.message ?? 'Не удалось экспортировать аналитику',
        })
        return
      }
      const fileName = simulationAnalyticsFileName(session.schedule.id)
      try {
        downloadAnalyticsJson(fileName, result.json)
      } catch (error) {
        setNotice({
          tone: 'error',
          message: `Не удалось скачать аналитику: ${errorMessage(error)}`,
        })
        return
      }
      setNotice({
        tone: 'success',
        message: `Аналитика сохранена: ${fileName}`,
      })
    } catch (error) {
      if (
        mountedRef.current &&
        controllerRef.current === activeController
      ) {
        setNotice({
          tone: 'error',
          message: `Не удалось экспортировать аналитику: ${errorMessage(error)}`,
        })
      }
    } finally {
      if (mountedRef.current && controllerRef.current === activeController) {
        setActionPending(null)
      }
    }
  }, [controllerRef])

  const exportResearch = useCallback(async (): Promise<void> => {
    const activeController = controllerRef.current
    const session = activeSessionRef.current
    if (!activeController || !session) return
    const isCurrent = () =>
      mountedRef.current &&
      controllerRef.current === activeController &&
      activeSessionRef.current === session
    setActionPending('research')
    try {
      const report = await activeController.requestResearchReport()
      if (!isCurrent()) return
      const csv = simulationResearchCsv(report, session.map.points)
      const fileName = simulationResearchFileName(session.schedule.id)
      downloadBinaryFile(
        fileName,
        new TextEncoder().encode(csv).buffer,
        'text/csv;charset=utf-8',
      )
      setNotice({
        tone: 'success',
        message: `Статистика переходов сохранена: ${fileName} (строк: ${report.trips.length})`,
      })
    } catch (error) {
      if (isCurrent()) {
        setNotice({
          tone: 'error',
          message: `Не удалось скачать статистику переходов: ${errorMessage(error)}`,
        })
      }
    } finally {
      if (isCurrent()) setActionPending(null)
    }
  }, [controllerRef])

  const handleImportResult = useCallback(
    async (result: ImportResult): Promise<void> => {
      if (result.status === 'imported') {
        const stored = await refreshData()
        const entityId = result.entity.id
        if (result.document.kind === 'map') {
          setSelectedMapId(entityId)
          setSelectedScheduleId('')
          setPeriodStart('')
          setPeriodEnd('')
          setNotice({
            tone: result.diagnostics.some(
              (diagnostic) => diagnostic.severity === 'error',
            )
              ? 'warning'
              : 'success',
            message: `Карта «${result.entity.name}» импортирована из JSON`,
            ...(result.diagnostics.length > 0
              ? { diagnostics: result.diagnostics }
              : {}),
          })
          return
        }
        if (result.document.kind === 'schedule') {
          const schedule = result.entity as ScheduleEntity
          const mapExists = stored?.maps.some(
            (map) => map.id === schedule.mapId,
          )
          if (mapExists) {
            setSelectedMapId(schedule.mapId)
            setSelectedScheduleId(schedule.id)
            applyScheduleDefaults(schedule)
            setNotice({
              tone: result.diagnostics.some(
                (diagnostic) => diagnostic.severity === 'error',
              )
                ? 'warning'
                : 'success',
              message: `Расписание «${schedule.name}» импортировано из JSON и выбрано`,
              ...(result.diagnostics.length > 0
                ? { diagnostics: result.diagnostics }
                : {}),
            })
          } else {
            setNotice({
              tone: 'warning',
              message: `Расписание «${schedule.name}» импортировано, но карта ${schedule.mapId} отсутствует в локальном хранилище — импортируйте карту и выберите расписание`,
              ...(result.diagnostics.length > 0
                ? { diagnostics: result.diagnostics }
                : {}),
            })
          }
          return
        }
        setNotice({
          tone: 'success',
          message: 'Документ импортирован из JSON',
        })
        return
      }
      if (result.status === 'conflict') {
        setPendingConflict(result)
        setNotice({ tone: 'warning', message: conflictReasonMessage(result.reason) })
        return
      }
      if (result.status === 'rejected') {
        setNotice({
          tone: 'error',
          message: result.error.message,
          ...(result.error.issues ? { issues: result.error.issues } : {}),
        })
        return
      }
      setNotice({ tone: 'info', message: 'Импорт отменён' })
    },
    [refreshData, applyScheduleDefaults],
  )

  const importJsonFile = useCallback(
    async (kind: 'map' | 'schedule', file: File): Promise<void> => {
      if (activeSessionRef.current) return
      try {
        const text = await file.text()
        const parsed = parseSimulationImportJson(kind, text)
        if (!parsed.ok) {
          setNotice({
            tone: 'error',
            message: parsed.message,
            ...(parsed.issues ? { issues: parsed.issues } : {}),
          })
          return
        }
        setBusy(true)
        try {
          const result = await repository.importDocument(parsed.document)
          await handleImportResult(result)
        } finally {
          if (mountedRef.current) setBusy(false)
        }
      } catch (error) {
        if (mountedRef.current) {
          setNotice({
            tone: 'error',
            message: `Не удалось импортировать JSON: ${errorMessage(error)}`,
          })
        }
      }
    },
    [repository, handleImportResult],
  )

  const importMapFile = useCallback(
    (file: File) => importJsonFile('map', file),
    [importJsonFile],
  )
  const importScheduleFile = useCallback(
    (file: File) => importJsonFile('schedule', file),
    [importJsonFile],
  )

  const confirmImportConflict = useCallback(async (): Promise<void> => {
    const pending = pendingConflict
    if (!pending) return
    setBusy(true)
    try {
      const result = await repository.importDocument(pending.document, {
        conflict: 'replace',
        expectedExisting: pending.existing,
      })
      if (!mountedRef.current) return
      if (result.status === 'conflict') {
        setPendingConflict(result)
        setNotice({
          tone: 'warning',
          message: conflictReasonMessage(result.reason),
        })
        return
      }
      setPendingConflict(null)
      await handleImportResult(result)
    } catch (error) {
      if (mountedRef.current) {
        setNotice({
          tone: 'error',
          message: `Не удалось выполнить импорт: ${errorMessage(error)}`,
        })
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }, [pendingConflict, repository, handleImportResult])

  const cancelImportConflict = useCallback(() => {
    if (busy) return
    setPendingConflict(null)
    setNotice({
      tone: 'info',
      message: 'Импорт отменён, сохранённая запись не изменена',
    })
  }, [busy])

  const launch = useCallback(async (): Promise<void> => {
    if (!controller || !launchInput || !validation) {
      setNotice({
        tone: 'warning',
        message: 'Сначала выберите карту и её расписание',
      })
      return
    }
    if (missingGroupIds.length > 0) {
      setNotice({
        tone: 'error',
        message: `Запуск заблокирован: отсутствуют группы ${missingGroupIds.join(', ')}`,
        diagnostics: validation.diagnostics,
        issues: validation.issues,
      })
      return
    }
    if (!validation.ready) {
      setNotice({
        tone: 'error',
        message: 'Запуск заблокирован: исправьте диагностику и параметры',
        diagnostics: validation.diagnostics,
        issues: validation.issues,
      })
      return
    }
    const frozen = createSimulationLaunchSnapshot(launchInput)
    if (!frozen.ok) {
      setNotice({
        tone: 'error',
        message:
          frozen.validation.issues[0]?.message ??
          'Запуск не прошёл проверку исходных данных',
        diagnostics: frozen.validation.diagnostics,
        issues: frozen.validation.issues,
      })
      return
    }
    const session = frozen.snapshot
    const workerInput: SimulationLaunchInput = {
      map: session.map,
      groups: session.groups,
      schedule: session.schedule,
      period: session.period,
      settings: launchInput.settings,
      renderEnabled: session.renderEnabled,
      ...(session.zones !== undefined ? { zones: session.zones } : {}),
      ...(session.recordingIntervalSeconds !== undefined
        ? { recordingIntervalSeconds: session.recordingIntervalSeconds }
        : {}),
    }

    setSelectedPointId(null)
    setActionPending('launch')
    setNotice(null)
    const launchPromise = controller.launch(workerInput)
    refreshState()
    setActiveSession(session)
    setSpeedState(1)
    try {
      const result = await launchPromise
      if (!mountedRef.current || controllerRef.current !== controller) return
      if (!result.ok) {
        setActiveSession(null)
        setNotice({
          tone: 'error',
          message:
            result.validation.issues[0]?.message ?? 'Запуск отклонён Worker',
          diagnostics: result.validation.diagnostics,
          issues: result.validation.issues,
        })
        return
      }
      if (!session.renderEnabled) {
        // Worker сам ведёт headless-расчёт порциями без ограничения скорости
        // и без периодических кадров: искусственно менять множитель не нужно.
        refreshState()
      }
    } catch (error) {
      if (mountedRef.current && controllerRef.current === controller) {
        setActiveSession(null)
        setNotice({
          tone: 'error',
          message: `Не удалось запустить расчёт: ${errorMessage(error)}`,
        })
      }
    } finally {
      if (mountedRef.current && controllerRef.current === controller) {
        setActionPending(null)
      }
    }
  }, [
    controller,
    controllerRef,
    launchInput,
    validation,
    missingGroupIds,
    refreshState,
  ])

  const cancelPreparation = useCallback(async (): Promise<void> => {
    if (!controller || !activeSession || status !== 'preparing') return
    setActionPending('cancel')
    try {
      const result = await controller.cancelPreparation()
      if (!mountedRef.current || controllerRef.current !== controller) return
      if (!result.ok) {
        setNotice({
          tone: 'error',
          message: result.message ?? 'Не удалось отменить подготовку',
        })
        return
      }
      setActiveSession(null)
      setSpeedState(1)
      refreshState()
      setNotice({
        tone: 'info',
        message: 'Подготовка отменена. Можно выбрать данные и параметры заново.',
      })
    } finally {
      if (mountedRef.current && controllerRef.current === controller) {
        setActionPending(null)
      }
    }
  }, [controller, controllerRef, activeSession, status, refreshState])

  const pause = useCallback(async (): Promise<void> => {
    if (!controller || !activeSession || status !== 'running') return
    setActionPending('pause')
    try {
      const result = await controller.pause()
      if (!mountedRef.current || controllerRef.current !== controller) return
      if (!result.ok) {
        setNotice({
          tone: 'error',
          message: result.message ?? 'Не удалось поставить расчёт на паузу',
        })
      }
      refreshState()
    } finally {
      if (mountedRef.current && controllerRef.current === controller) {
        setActionPending(null)
      }
    }
  }, [controller, controllerRef, activeSession, status, refreshState])

  const resume = useCallback(async (): Promise<void> => {
    if (!controller || !activeSession || status !== 'paused') return
    setActionPending('resume')
    try {
      const result = await controller.resume()
      if (!mountedRef.current || controllerRef.current !== controller) return
      if (!result.ok) {
        setNotice({
          tone: 'error',
          message: result.message ?? 'Не удалось продолжить расчёт',
        })
      }
      refreshState()
    } finally {
      if (mountedRef.current && controllerRef.current === controller) {
        setActionPending(null)
      }
    }
  }, [controller, controllerRef, activeSession, status, refreshState])

  const setSpeed = useCallback(
    async (nextSpeed: SimulationSpeed): Promise<void> => {
      if (!controller || !activeSession) return
      if (!SIMULATION_SPEEDS.includes(nextSpeed)) return
      const previous = speed
      setSpeedState(nextSpeed)
      const result = await controller.setSpeed(nextSpeed)
      if (!mountedRef.current || controllerRef.current !== controller) return
      if (!result.ok) {
        setSpeedState(previous)
        setNotice({
          tone: 'error',
          message: result.message ?? 'Не удалось изменить скорость расчёта',
        })
      }
      refreshState()
    },
    [controller, controllerRef, activeSession, speed, refreshState],
  )

  const requestReset = useCallback(() => {
    if (!activeSessionRef.current) return
    setResetSaveError(null)
    setResetSavedMessage(null)
    setResetDialogOpen(true)
  }, [])

  const cancelReset = useCallback(() => {
    if (actionPending === 'reset' || actionPending === 'recording-reset') {
      return
    }
    setResetDialogOpen(false)
    setResetSaveError(null)
    setResetSavedMessage(null)
  }, [actionPending])

  const saveBeforeReset = useCallback(async (): Promise<void> => {
    if (actionPending === 'reset' || actionPending === 'recording-reset') {
      return
    }
    if (!activeSessionRef.current) return
    setActionPending('recording-reset')
    try {
      const outcome = await exportRecordingFile()
      if (!mountedRef.current) return
      if (!outcome.ok) {
        setResetSavedMessage(null)
        setResetSaveError(`${outcome.message}. Эксперимент не сброшен.`)
        return
      }
      setResetSaveError(null)
      setResetSavedMessage(
        `Запись .crowdrec сохранена: ${outcome.fileName} (${outcome.snapshotCount} снимков, интервал ${outcome.intervalSeconds} с, ${outcome.finalized ? 'финальная' : 'промежуточная'})`,
      )
    } finally {
      if (mountedRef.current) setActionPending(null)
    }
  }, [actionPending, exportRecordingFile])

  const confirmReset = useCallback(async (): Promise<void> => {
    const session = activeSessionRef.current
    const activeController = controller
    if (!session) {
      setResetDialogOpen(false)
      return
    }
    if (!activeController) {
      setActiveSession(null)
      setResetDialogOpen(false)
      return
    }
    const currentStatus = controllerState?.status ?? status
    if (currentStatus === 'preparing') {
      setNotice({
        tone: 'warning',
        message: 'Сначала отмените подготовку, затем изменить параметры',
      })
      return
    }
    setActionPending('reset')
    try {
      if (
        currentStatus === 'running' ||
        currentStatus === 'paused' ||
        currentStatus === 'completed'
      ) {
        const result = await activeController.reset()
        if (
          !mountedRef.current ||
          controllerRef.current !== activeController
        ) {
          return
        }
        if (!result.ok) {
          setNotice({
            tone: 'error',
            message: result.message ?? 'Не удалось сбросить эксперимент',
          })
          return
        }
      }
      if (!mountedRef.current || controllerRef.current !== activeController) {
        return
      }
      const preservedZones =
        analyticsView?.zones ?? session.zones ?? setupZones
      setSetupZones(preservedZones)
      setSelectedPointId(null)
      setActiveSession(null)
      setSpeedState(1)
      setResetDialogOpen(false)
      setResetSaveError(null)
      setResetSavedMessage(null)
      refreshState()
      setNotice({
        tone: 'info',
        message:
          'Эксперимент сброшен. Можно заново выбрать карту, расписание и параметры запуска.',
      })
    } catch (error) {
      if (mountedRef.current && controllerRef.current === activeController) {
        setNotice({
          tone: 'error',
          message: `Не удалось сбросить эксперимент: ${errorMessage(error)}`,
        })
      }
    } finally {
      if (
        mountedRef.current &&
        controllerRef.current === activeController
      ) {
        setActionPending(null)
      }
    }
  }, [
    controller,
    controllerRef,
    controllerState,
    status,
    refreshState,
    analyticsView,
    setupZones,
  ])

  const selectAgent = useCallback(
    (agentId: string | null): void => {
      if (agentId !== null) setSelectedPointId(null)
      const activeController = controller
      if (!activeController || !activeSessionRef.current) return
      void activeController
        .selectAgent(agentId)
        .then((result) => {
          if (!mountedRef.current || controllerRef.current !== activeController) {
            return
          }
          if (!result.ok) {
            setNotice({
              tone: 'error',
              message: result.message ?? 'Не удалось выбрать агента',
            })
          }
        })
        .catch((error: unknown) => {
          if (
            mountedRef.current &&
            controllerRef.current === activeController
          ) {
            setNotice({
              tone: 'error',
              message: `Не удалось выбрать агента: ${errorMessage(error)}`,
            })
          }
        })
    },
    [controller, controllerRef],
  )

  const selectPoint = useCallback((pointId: string | null): void => {
    setSelectedPointId(pointId)
  }, [])

  const zoneDelegateRef = useRef<CanvasToolHandlers>({})
  const zoneBaseDelegate = useMemo<CanvasToolHandlers>(
    () => ({
      onPointerDown: (event) =>
        zoneDelegateRef.current.onPointerDown?.(event),
      onPointerMove: (event) =>
        zoneDelegateRef.current.onPointerMove?.(event),
      onPointerUp: (event) => zoneDelegateRef.current.onPointerUp?.(event),
      onPointerCancel: (event) =>
        zoneDelegateRef.current.onPointerCancel?.(event),
    }),
    [],
  )
  const zoneDefaultWindow = useMemo(() => {
    const period = activeSession?.period ?? {
      start: periodStart,
      end: periodEnd,
    }
    const from = tryParseLocalDateTime(period.start)
    const to = tryParseLocalDateTime(period.end)
    if (from !== null && to !== null && from < to) {
      return { from: period.start, to: period.end }
    }
    return {
      from: DEFAULT_NEW_ZONE_OBSERVATION_WINDOW.from,
      to: DEFAULT_NEW_ZONE_OBSERVATION_WINDOW.to,
    }
  }, [activeSession, periodStart, periodEnd])

  const zoneInteraction = useZoneInteraction({
    phase: zonesPhase,
    zones,
    selectedZoneId,
    mode: zoneMode,
    view: canvasView,
    currentModelTimeMs: analyticsModelTimeMs,
    defaultObservationWindow: zoneDefaultWindow,
    onSelectZone: setSelectedZoneId,
    onCreateZone: upsertZone,
    onUpdateZone: upsertZone,
    baseToolHandlers: zoneBaseDelegate,
  })

  const wrapCanvasToolHandlers = useCallback(
    (base: CanvasToolHandlers): CanvasToolHandlers => {
      zoneDelegateRef.current = base
      return zoneInteraction.toolHandlers
    },
    [zoneInteraction.toolHandlers],
  )

  const selectZone = useCallback((zoneId: string | null) => {
    setSelectedZoneId(zoneId)
  }, [])

  const changeZoneMode = useCallback((mode: ZoneToolMode) => {
    setZoneMode(mode)
  }, [])

  const updateCanvasView = useCallback((view: MapCanvasViewChange | null) => {
    setCanvasView(view)
  }, [])

  useEffect(() => {
    if (selectedZoneId && !zones.some((zone) => zone.id === selectedZoneId)) {
      setSelectedZoneId(null)
    }
  }, [zones, selectedZoneId])

  return {
    repository,
    controller,
    controllerState,
    engineError,
    creationError,
    loading,
    busy,
    actionPending,
    notice,
    dismissNotice,
    storedMaps,
    storedSchedules,
    storedGroups,
    schedulesForMap,
    storageDiagnostics,
    selectedMap,
    selectedSchedule,
    selectedMapId,
    selectedScheduleId,
    periodStart,
    periodEnd,
    settingsDraft,
    renderEnabled,
    recordingIntervalDraft,
    recordingIntervalSeconds,
    recordingIntervalApplied,
    updateRecordingInterval,
    zones,
    zoneSummaries,
    zonesPhase,
    selectedZoneId,
    selectZone,
    zoneMode,
    changeZoneMode,
    canvasView,
    updateCanvasView,
    zoneBusy,
    upsertZone,
    deleteZone,
    pendingZoneAction: zoneInteraction.pendingAction,
    confirmZoneAction: zoneInteraction.confirmPendingAction,
    cancelZoneAction: zoneInteraction.cancelPendingAction,
    zoneDraftRect: zoneInteraction.draftRect,
    zoneResizePreview: zoneInteraction.resizePreview,
    zoneToolHandlers: zoneInteraction.toolHandlers,
    wrapCanvasToolHandlers,
    analyticsModelTimeMs,
    exportAnalytics,
    exportResearch,
    downloadCurrentRecording,
    validation,
    missingGroupIds,
    launchInput,
    canLaunch,
    refreshData,
    selectMap,
    selectSchedule,
    setPeriod,
    resetPeriodToSchedule,
    updateSetting,
    setRenderEnabled: setRenderEnabledSafe,
    importMapFile,
    importScheduleFile,
    pendingConflict,
    confirmImportConflict,
    cancelImportConflict,
    activeSession,
    isExperimentActive,
    status,
    speed,
    snapshot: liveSnapshot,
    snapshotView,
    selectedAgent: snapshotView?.selectedAgent ?? null,
    selectedPointId,
    selectPoint,
    flowFieldView,
    flowFieldUnavailableReason,
    canvasMap,
    canvasAgents,
    appliedSettings,
    totalSteps,
    modelStep,
    modelProgressFraction,
    modelTimeMs,
    modelTimeLabel,
    elapsedSeconds,
    preparationProgress,
    unreachableAgentCount,
    unreachableGoalCount,
    unreachableGoalIds,
    visualizationDisabled,
    launch,
    cancelPreparation,
    pause,
    resume,
    setSpeed,
    requestReset,
    cancelReset,
    saveBeforeReset,
    confirmReset,
    resetDialogOpen,
    resetSaveError,
    resetSavedMessage,
    selectAgent,
  }
}

export type SimulationWorkspaceController = ReturnType<
  typeof useSimulationWorkspace
>
