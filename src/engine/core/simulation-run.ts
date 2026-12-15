import {
  ZoneAnalyticsAccumulator,
  type ZoneAnalyticsConfig,
  type ZoneAnalyticsReportMeta,
  type ZoneAnalyticsSummary,
} from '@/engine/analytics'
import { SimulationRecorder } from '@/engine/recording'
import { ResearchAccumulator, type ResearchReport } from '@/engine/research'
import { buildFlowFieldViewSnapshot } from '@/engine/flow-field-view/snapshot'
import type {
  FlowFieldViewField,
  FlowFieldViewSnapshot,
} from '@/engine/flow-field-view/types'
import type { AnalyticsEntity } from '@/models/analytics'
import type {
  AppliedSimulationSettings,
  PointLoadState,
  SelectedAgentDetails,
  SimulationAgentDescriptor,
  SimulationAnalyticsReportMetaInput,
  SimulationLaunchSnapshot,
  SimulationPreparationProgress,
  SimulationStateSnapshot,
  SimulationStepHooks,
  SimulationStepObservation,
} from './types'
import { DEFAULT_RECORDING_INTERVAL_SECONDS } from './types'
import {
  createScheduleAgents,
  ScheduleRoomController,
  type ScheduleAgent,
} from '@/engine/schedules'
import { tryParseLocalDateTime } from '@/models/time'
import { IdSchema, NameSchema } from '@/models/common'
import { parseSimulationAnalyticsReportMeta, parseSimulationZoneConfig } from './zones'
import {
  createSimulationPhysics,
  prepareSimulationNavigation,
  type SimulationNavigationAdapter,
  type SimulationPhysicsAdapter,
} from './adapters'

export interface SimulationRunOptions {
  readonly hooks?: SimulationStepHooks
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Один последовательный расчёт: подготовка Flow Field, расписания и помещений,
 * навигация через адаптер, шаг физики через адаптер и снимок состояния.
 * Ядро не зависит от браузерного UI, Worker и рендера.
 */
export class SimulationRun {
  readonly launch: SimulationLaunchSnapshot
  readonly appliedSettings: AppliedSimulationSettings
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly totalSteps: number
  readonly agentDescriptors: readonly SimulationAgentDescriptor[]
  readonly recordingIntervalSeconds: number

  private readonly agents: readonly ScheduleAgent[]
  private readonly radiusM: Float64Array
  private readonly projectionGoalPointIds: readonly string[]
  private readonly hooks: SimulationStepHooks | undefined
  private readonly agentIndexById = new Map<string, number>()
  private readonly fullNameByAgentId = new Map<string, string>()

  private navigation: SimulationNavigationAdapter | null = null
  private schedule: ScheduleRoomController | null = null
  private research: ResearchAccumulator | null = null
  private physics: SimulationPhysicsAdapter | null = null
  private directionX: Float64Array | null = null
  private directionY: Float64Array | null = null
  private stepCount = 0
  private activeMask: Uint8Array = new Uint8Array(0)
  private goalPointIds: (string | null)[] = []
  private selectedAgentId: string | null = null
  private analytics: ZoneAnalyticsAccumulator
  private recorder: SimulationRecorder
  private recordingError: string | null = null
  private recordingFinalizePromise: Promise<Uint8Array> | null = null
  private recordingVersion = 0

  constructor(
    launch: SimulationLaunchSnapshot,
    options: SimulationRunOptions = {},
  ) {
    this.launch = launch
    this.appliedSettings = launch.appliedSettings
    this.hooks = options.hooks
    this.periodStartMs = this.requireTimeMs(launch.period.start)
    this.periodEndMs = this.requireTimeMs(launch.period.end)
    if (this.periodEndMs <= this.periodStartMs) {
      throw new RangeError('Период запуска должен иметь конец позже начала')
    }
    this.analytics = new ZoneAnalyticsAccumulator({
      zones: launch.zones ?? [],
      initialObserveFromMs: this.periodStartMs,
    })
    this.recordingIntervalSeconds =
      launch.recordingIntervalSeconds ?? DEFAULT_RECORDING_INTERVAL_SECONDS
    this.recorder = this.createRecorder()
    this.totalSteps = Math.max(
      0,
      Math.floor(
        (this.periodEndMs - this.periodStartMs) /
          (this.appliedSettings.stepSeconds * 1000) +
          1e-9,
      ),
    )

    for (const group of launch.groups) {
      for (const member of group.members) {
        this.fullNameByAgentId.set(member.id, member.fullName)
      }
    }
    this.agents = createScheduleAgents({
      map: launch.map,
      schedule: launch.schedule,
      groups: launch.groups,
    })
    this.radiusM = new Float64Array(this.agents.length)
    const descriptors: SimulationAgentDescriptor[] = []
    this.agents.forEach((agent, index) => {
      this.radiusM[index] = agent.radiusM
      this.agentIndexById.set(agent.id, index)
      descriptors.push(
        Object.freeze({
          agentIndex: agent.index,
          agentId: agent.id,
          groupId: agent.groupId,
          fullName: this.fullNameByAgentId.get(agent.id) ?? '',
          radiusM: agent.radiusM,
          maxSpeedMps: agent.maxSpeedMps,
          accelerationMps2: agent.accelerationMps2,
          startPointId: agent.startPointId,
        }),
      )
    })
    Object.freeze(descriptors)
    this.agentDescriptors = descriptors

    const goals: string[] = []
    const seenGoals = new Set<string>()
    for (const record of launch.schedule.records) {
      if (seenGoals.has(record.destinationPointId)) continue
      seenGoals.add(record.destinationPointId)
      goals.push(record.destinationPointId)
    }
    this.projectionGoalPointIds = Object.freeze(goals)
  }

  get isPrepared(): boolean {
    return (
      this.navigation !== null &&
      this.schedule !== null &&
      this.physics !== null
    )
  }

  get isCompleted(): boolean {
    return this.stepCount >= this.totalSteps
  }

  get preparedGoalPointIds(): readonly string[] {
    return this.projectionGoalPointIds
  }

  get unreachableGoalIds(): readonly string[] {
    return this.navigation?.unreachableGoalIds ?? []
  }

  get unreachableGoalCount(): number {
    return this.navigation?.unreachableGoalCount ?? 0
  }

  get completedSteps(): number {
    return this.stepCount
  }

  get stepSeconds(): number {
    return this.appliedSettings.stepSeconds
  }

  get elapsedSeconds(): number {
    return this.stepCount * this.appliedSettings.stepSeconds
  }

  get modelTimeMs(): number {
    return (
      this.periodStartMs + this.stepCount * this.appliedSettings.stepSeconds * 1000
    )
  }

  get selectedAgentIdValue(): string | null {
    return this.selectedAgentId
  }

  get selectedAgentDetails(): SelectedAgentDetails | null {
    return this.buildSelectedAgentDetails()
  }

  /**
   * Подготовка Flow Field и запуск среды расчёта. Генератор отдаёт прогресс
   * порциями, что позволяет Worker обрабатывать команды между порциями.
   */
  *prepare(): Generator<SimulationPreparationProgress, void, void> {
    if (this.isPrepared) {
      throw new Error('Подготовка расчёта уже выполнена')
    }
    const navigationIterator = prepareSimulationNavigation({
      map: this.launch.map,
      activeParticipants: this.agents.map((agent) => ({
        radiusM: agent.radiusM,
        active: true,
      })),
      goalPointIds: this.projectionGoalPointIds,
      cellSizeM: this.appliedSettings.cellSizeM,
    })
    let next = navigationIterator.next()
    while (!next.done) {
      const progress = next.value
      if (progress.phase !== 'complete') {
        yield {
          phase: progress.phase,
          completed: progress.completed,
          total: progress.total,
          fraction: progress.fraction,
          ...(progress.goalPointId !== undefined
            ? { goalPointId: progress.goalPointId }
            : {}),
        }
      }
      next = navigationIterator.next()
    }
    this.navigation = next.value
    yield { phase: 'runtime', completed: 0, total: 1, fraction: 0 }
    this.initializeRuntime()
    this.seedAnalyticsAll()
    this.recordInitialSnapshot()
    yield { phase: 'complete', completed: 1, total: 1, fraction: 1 }
  }

  /** Возвращает расчёт к начальному состоянию, сохраняя подготовленные поля. */
  reset(): void {
    if (!this.isPrepared) {
      throw new Error('Расчёт ещё не подготовлен')
    }
    this.initializeRuntime()
    this.resetAnalyticsAll()
    this.seedAnalyticsAll()
    this.resetRecording()
  }

  get recordingToken(): number {
    return this.recordingVersion
  }

  get recordingFailure(): string | null {
    return this.recordingError
  }

  get recordingSnapshotCount(): number {
    return this.recorder.snapshotCount
  }

  get isRecordingFinalized(): boolean {
    return this.recorder.isFinalized
  }

  async exportRecording(): Promise<Uint8Array> {
    const token = this.recordingVersion
    if (this.recordingError !== null) {
      throw new Error(this.recordingError)
    }
    try {
      return await this.recorder.exportRecording()
    } catch (error) {
      if (this.recordingVersion === token) {
        this.recordingError = errorMessage(error)
      }
      throw error
    }
  }

  finalizeRecording(): Promise<Uint8Array> {
    if (this.recordingFinalizePromise) {
      return this.recordingFinalizePromise
    }
    if (this.recordingError !== null) {
      return Promise.reject(new Error(this.recordingError))
    }
    const token = this.recordingVersion
    const recorder = this.recorder
    const promise = (async () => {
      try {
        return await recorder.finalize(this.captureRecordingState())
      } catch (error) {
        if (this.recordingVersion === token) {
          this.recordingError = errorMessage(error)
        }
        throw error
      }
    })()
    this.recordingFinalizePromise = promise
    void promise.catch(() => undefined)
    return promise
  }

  /**
   * Собирает компактный снимок фактически рассчитанных полей направлений.
   * Направления копируются в пределах бюджета и не отсоединяют буферы навигации.
   */
  createFlowFieldViewSnapshot(
    runId: string,
    budgetBytes?: number,
  ): FlowFieldViewSnapshot {
    const navigation = this.navigation
    if (!navigation) {
      throw new Error('Навигация ещё не подготовлена')
    }
    const metadataList = navigation.listFlowFieldMetadata()
    return buildFlowFieldViewSnapshot({
      runId,
      map: this.launch.map,
      grid: navigation.getFlowFieldGrid(),
      fields: metadataList.map((metadata) => ({
        metadata,
        copyDirections: () =>
          navigation.copyFlowFieldDirections(metadata.goalPointId),
      })),
      ...(budgetBytes !== undefined ? { budgetBytes } : {}),
    })
  }

  /** Возвращает метаданные и копию направлений выбранного рассчитанного поля. */
  getFlowFieldViewField(goalPointId: string): FlowFieldViewField | null {
    const navigation = this.navigation
    if (!navigation) {
      throw new Error('Навигация ещё не подготовлена')
    }
    const metadata = navigation.getFlowFieldMetadata(goalPointId)
    if (!metadata) return null
    if (metadata.status !== 'ready') {
      return {
        ...metadata,
        directionsStatus: 'unreachable',
        directions: null,
      }
    }
    const directions = navigation.copyFlowFieldDirections(goalPointId)
    if (!directions) {
      return {
        ...metadata,
        directionsStatus: 'deferred',
        directions: null,
      }
    }
    return {
      ...metadata,
      directionsStatus: 'included',
      directions,
    }
  }

  get analyticsModelTimeMs(): number | null {
    return this.analytics.currentModelTimeMs
  }

  getResearchReport(): ResearchReport {
    if (!this.research) throw new Error('Расчёт ещё не подготовлен')
    return this.research.report(this.modelTimeMs)
  }

  getAnalyticsSummaries(): readonly ZoneAnalyticsSummary[] {
    return this.analytics.listZoneSummaries()
  }

  getAnalyticsSummary(zoneId: string): ZoneAnalyticsSummary | undefined {
    return this.analytics.getZoneSummary(zoneId)
  }

  /**
   * Создаёт или изменяет зону на текущем модельном времени запуска.
   * Метрики сбрасываются только у этой зоны; остальные не затрагиваются.
   */
  upsertAnalyticsZone(config: ZoneAnalyticsConfig): void {
    const parsed = parseSimulationZoneConfig(config)
    if (!parsed.ok) {
      throw new RangeError(
        parsed.issues[0]?.message ?? 'Некорректная конфигурация зоны',
      )
    }
    this.analytics.upsertZone(parsed.config, this.modelTimeMs)
    this.seedAnalytics(parsed.config.id)
  }

  removeAnalyticsZone(zoneId: string): boolean {
    return this.analytics.removeZone(zoneId)
  }

  /** Собирает совместимый с v1 отчёт текущих агрегатов без временных рядов. */
  buildAnalyticsReport(
    metaInput?: SimulationAnalyticsReportMetaInput,
  ): AnalyticsEntity {
    const parsedMeta = parseSimulationAnalyticsReportMeta(metaInput)
    if (!parsedMeta.ok) {
      throw new RangeError(parsedMeta.message)
    }
    const id =
      parsedMeta.meta.id ??
      IdSchema.parse(`analytics-${this.launch.schedule.id}`)
    const name =
      parsedMeta.meta.name ??
      NameSchema.parse(
        `Аналитика: ${this.launch.schedule.name}`.slice(0, 200),
      )
    const meta: ZoneAnalyticsReportMeta = {
      id,
      name,
      mapId: this.launch.map.id,
      period: this.launch.period,
    }
    return this.analytics.buildReport(meta)
  }

  private resetAnalyticsAll(): void {
    const configs = this.analytics
      .listZoneSummaries()
      .map((summary) => summary.config)
    this.analytics = new ZoneAnalyticsAccumulator({
      zones: configs,
      initialObserveFromMs: this.periodStartMs,
    })
  }

  private createRecorder(): SimulationRecorder {
    // Модуль записи строго проверяет метаданные запуска и не знает о зонах
    // и параметрах аналитики, поэтому передаём ему совместимый снимок.
    const recordingLaunch: SimulationLaunchSnapshot = {
      map: this.launch.map,
      groups: this.launch.groups,
      schedule: this.launch.schedule,
      period: this.launch.period,
      appliedSettings: this.launch.appliedSettings,
      renderEnabled: this.launch.renderEnabled,
    }
    return new SimulationRecorder(recordingLaunch, {
      intervalSeconds: this.recordingIntervalSeconds,
    })
  }

  private recordInitialSnapshot(): void {
    if (this.recordingError !== null) return
    try {
      this.recorder.recordInitialSnapshot(this.captureRecordingState())
    } catch (error) {
      this.recordingError = errorMessage(error)
    }
  }

  private resetRecording(): void {
    this.recordingVersion += 1
    this.recordingError = null
    this.recordingFinalizePromise = null
    this.recorder = this.createRecorder()
    this.recordInitialSnapshot()
  }

  private observeRecording(observation: SimulationStepObservation): void {
    if (this.recordingError !== null) return
    try {
      this.recorder.observeStep(observation, () =>
        this.captureRecordingState(),
      )
    } catch (error) {
      this.recordingError = errorMessage(error)
    }
  }

  private seedAnalyticsAll(): void {
    this.seedAnalytics()
  }

  private seedAnalytics(zoneId?: string): void {
    const physics = this.physics
    if (!physics) {
      throw new Error('Расчёт ещё не подготовлен')
    }
    const state = physics.state
    this.analytics.seedObservation(
      {
        modelTimeMs: this.modelTimeMs,
        x: state.x,
        y: state.y,
        vx: state.vx,
        vy: state.vy,
        active: this.activeMask,
      },
      zoneId,
    )
  }

  step(): SimulationStepObservation {
    const navigation = this.navigation
    const schedule = this.schedule
    const physics = this.physics
    const directionX = this.directionX
    const directionY = this.directionY
    if (!navigation || !schedule || !physics || !directionX || !directionY) {
      throw new Error('Расчёт ещё не подготовлен')
    }
    if (this.isCompleted) {
      throw new Error('Период эксперимента завершён')
    }
    const dt = this.appliedSettings.stepSeconds
    const timeStartMs = this.periodStartMs + this.stepCount * dt * 1000
    const before = physics.state
    const scheduleResult = schedule.advanceAt(timeStartMs, {
      x: before.x,
      y: before.y,
    })
    if (scheduleResult.exitPlacements.length > 0) {
      physics.applyExitPlacements(scheduleResult.exitPlacements)
    }
    const current = physics.state
    navigation.sampleDirections(
      {
        count: this.agents.length,
        x: current.x,
        y: current.y,
        radiusM: this.radiusM,
        goalPointIds: scheduleResult.goalPointIds,
        active: scheduleResult.activeMask,
      },
      directionX,
      directionY,
    )
    physics.step({
      dt,
      directionX,
      directionY,
      active: scheduleResult.activeMask,
    })
    this.stepCount += 1
    this.activeMask = new Uint8Array(scheduleResult.activeMask)
    this.goalPointIds = [...scheduleResult.goalPointIds]
    const timeEndMs = this.periodStartMs + this.stepCount * dt * 1000
    const state = physics.state
    const observation: SimulationStepObservation = {
      completedSteps: this.stepCount,
      stepIndex: this.stepCount - 1,
      dtSeconds: dt,
      timeStartMs,
      timeEndMs,
      modelTimeMs: timeEndMs,
      seed: this.appliedSettings.seed,
      state: {
        x: state.x,
        y: state.y,
        vx: state.vx,
        vy: state.vy,
      },
      activeMask: this.activeMask,
      goalPointIds: this.goalPointIds,
      roomEvents: scheduleResult.events,
      exitPlacements: scheduleResult.exitPlacements,
    }
    this.research!.observe(scheduleResult)
    this.analytics.observeStep(observation)
    this.observeRecording(observation)
    this.hooks?.onStep?.(observation)
    return observation
  }

  selectAgent(agentId: string | null): void {
    if (agentId === null) {
      this.selectedAgentId = null
      return
    }
    if (!this.agentIndexById.has(agentId)) {
      throw new RangeError(`Агент «${agentId}» не найден в эксперименте`)
    }
    this.selectedAgentId = agentId
  }

  getSelectedAgentDetails(): SelectedAgentDetails | null {
    return this.buildSelectedAgentDetails()
  }

  captureStateSnapshot(): SimulationStateSnapshot {
    return this.buildStateSnapshot(true)
  }

  private buildStateSnapshot(
    includeSelectedAgent: boolean,
  ): SimulationStateSnapshot {
    const schedule = this.schedule
    const physics = this.physics
    const navigation = this.navigation
    if (!schedule || !physics || !navigation) {
      throw new Error('Расчёт ещё не подготовлен')
    }
    const state = physics.state
    const count = this.agents.length
    const x = new Float64Array(count)
    const y = new Float64Array(count)
    const vx = new Float64Array(count)
    const vy = new Float64Array(count)
    x.set(state.x)
    y.set(state.y)
    vx.set(state.vx)
    vy.set(state.vy)
    const active = this.activeMask.slice()
    const rooms = schedule.rooms
    const points: PointLoadState[] = this.launch.map.points.map((point) => ({
      pointId: point.id,
      name: point.name,
      position: { x: point.position.x, y: point.position.y },
      capacity: point.room.capacity,
      throughput: point.room.throughput,
      occupancy: rooms.getOccupancy(point.id),
      freeCapacity: rooms.getFreeCapacity(point.id),
      entryQueueLength: rooms.getQueuedEntryAgentIds(point.id).length,
      exitQueueLength: rooms.getQueuedExitAgentIds(point.id).length,
    }))
    const selectedAgent = includeSelectedAgent
      ? this.buildSelectedAgentDetails()
      : null
    return {
      step: this.stepCount,
      modelTimeMs: this.modelTimeMs,
      elapsedSeconds: this.elapsedSeconds,
      periodStartMs: this.periodStartMs,
      periodEndMs: this.periodEndMs,
      count,
      state: { x, y, vx, vy, active },
      goalPointIds: [...this.goalPointIds],
      points,
      unreachableCount: schedule.unreachableAgentCount,
      unreachableAgentIds: schedule.unreachableAgentIds,
      unreachableGoalCount: navigation.unreachableGoalCount,
      unreachableGoalIds: [...navigation.unreachableGoalIds],
      selectedAgent,
    }
  }

  private captureRecordingState(): SimulationStateSnapshot {
    return this.buildStateSnapshot(false)
  }

  private initializeRuntime(): void {
    const navigation = this.navigation
    if (!navigation) {
      throw new Error('Навигация ещё не подготовлена')
    }
    const schedule = new ScheduleRoomController({
      map: this.launch.map,
      schedule: this.launch.schedule,
      groups: this.launch.groups,
      navigation,
      period: this.launch.period,
      pathTimeMargin: this.appliedSettings.pathTimeMargin,
    })
    const initial = schedule.getInitialPhysicsState()
    const initialState = {
      x: initial.x,
      y: initial.y,
      vx: initial.vx,
      vy: initial.vy,
    }
    if (!this.physics) {
      this.physics = createSimulationPhysics({
        map: this.launch.map,
        count: this.agents.length,
        parameters: {
          radiusM: initial.radiusM,
          maxSpeedMps: initial.maxSpeedMps,
          accelerationMps2: initial.accelerationMps2,
        },
        initialState,
        options: {
          neighborRadiusM: this.appliedSettings.neighborRadiusM,
          maxDeviationDeg: this.appliedSettings.neighborAngleDeg,
          followWeight: this.appliedSettings.followWeight,
          separationWeight: this.appliedSettings.separationWeight,
          overlapToleranceM: this.appliedSettings.overlapToleranceM,
          collisionIterations: this.appliedSettings.collisionIterations,
        },
      })
    } else {
      this.physics.reset(initialState)
    }
    this.schedule = schedule
    this.research = new ResearchAccumulator(schedule)
    this.stepCount = 0
    this.activeMask = new Uint8Array(initial.activeMask)
    this.goalPointIds = [...initial.goalPointIds]
    this.directionX = new Float64Array(this.agents.length)
    this.directionY = new Float64Array(this.agents.length)
  }

  private buildSelectedAgentDetails(): SelectedAgentDetails | null {
    if (this.selectedAgentId === null) return null
    const schedule = this.schedule
    const physics = this.physics
    const navigation = this.navigation
    if (!schedule || !physics || !navigation) {
      throw new Error('Расчёт ещё не подготовлен')
    }
    const agentIndex = this.agentIndexById.get(this.selectedAgentId)
    if (agentIndex === undefined) {
      throw new RangeError(`Агент «${this.selectedAgentId}» не найден`)
    }
    const descriptor = this.agentDescriptors[agentIndex]
    if (!descriptor) {
      throw new RangeError(`Описание агента ${agentIndex} отсутствует`)
    }
    const agentState = schedule.getAgentState(agentIndex)
    const state = physics.state
    const px = state.x[agentIndex]
    const py = state.y[agentIndex]
    const vx = state.vx[agentIndex]
    const vy = state.vy[agentIndex]
    if (px === undefined || py === undefined || vx === undefined || vy === undefined) {
      throw new RangeError(`Состояние агента ${agentIndex} отсутствует`)
    }
    const onMap = agentState.phase === 'on-map'
    const speedMps = onMap ? Math.hypot(vx, vy) : 0
    const route =
      onMap && agentState.targetPointId !== null
        ? navigation.getRoute(
            agentState.targetPointId,
            { x: px, y: py },
            descriptor.radiusM,
          )
        : null
    return {
      agentId: descriptor.agentId,
      agentIndex,
      groupId: descriptor.groupId,
      fullName: descriptor.fullName,
      radiusM: descriptor.radiusM,
      maxSpeedMps: descriptor.maxSpeedMps,
      accelerationMps2: descriptor.accelerationMps2,
      phase: agentState.phase,
      status: agentState.status,
      position: { x: px, y: py },
      velocity: onMap ? { x: vx, y: vy } : { x: 0, y: 0 },
      speedMps,
      goalPointId: agentState.targetPointId,
      targetRecordId: agentState.targetRecordId,
      targetOccurrenceIndex: agentState.targetOccurrenceIndex,
      insidePointId: agentState.insidePointId,
      exitRequested: agentState.exitRequested,
      anchorPointId: agentState.anchorPointId,
      route,
    }
  }

  private requireTimeMs(value: string): number {
    const parsed = tryParseLocalDateTime(value)
    if (parsed === null) {
      throw new RangeError(`Некорректное локальное время периода: ${value}`)
    }
    return parsed
  }
}
