import type { Vec2 } from '@/models/common'
import type { GroupEntity } from '@/models/group'
import type { MapEntity, MapPoint } from '@/models/map'
import {
  DEFAULT_PATH_TIME_MARGIN,
  type ExperimentPeriod,
  type ScheduleEntity,
} from '@/models/schedule'
import type { ScheduleOccurrence } from '@/models/validation'
import { isSupportedNumber, isSupportedPoint } from '@/engine/geometry'
import {
  RoomService,
  type RoomEvent,
  type RoomServiceOptions,
} from '@/engine/rooms'
import { tryParseLocalDateTime } from '@/models/time'
import {
  expandScheduleOccurrences,
  groupOccurrencesByGroup,
} from './calendar'
import {
  RouteLengthCache,
  type ScheduleNavigationSource,
} from './route-length-cache'
import {
  createInitialAgentArrays,
  createScheduleAgents,
  type ScheduleAgent,
  type ScheduleInitialAgentArrays,
} from './roster'

const MS_PER_SECOND = 1000

export type ScheduleAgentPhase = 'on-map' | 'inside'
export type ScheduleAgentStatus = 'waiting' | 'moving' | 'inside' | 'unreachable'

export interface ScheduleExitPlacement {
  readonly agentIndex: number
  readonly x: number
  readonly y: number
}

export interface ScheduleWaitEstimateRequest {
  readonly agentIndex: number
  readonly groupId: string
  readonly occurrence: ScheduleOccurrence
  readonly destinationPointId: string
  readonly arrivalMs: number
  readonly nowMs: number
  readonly pathLengthM: number | null
}

export type ScheduleWaitEstimator = (
  request: ScheduleWaitEstimateRequest,
) => number

export interface ScheduleControllerInput {
  readonly map: MapEntity
  readonly schedule: ScheduleEntity
  readonly groups: readonly GroupEntity[]
  readonly navigation: ScheduleNavigationSource
  /** Период запуска; по умолчанию период расписания. Не меняет расписание. */
  readonly period?: ExperimentPeriod
  /** Запас времени пути только для этого запуска; по умолчанию из расписания. */
  readonly pathTimeMargin?: number
  /** Оценка ожидания очереди в секундах; по умолчанию из RoomService. */
  readonly waitEstimator?: ScheduleWaitEstimator
  readonly roomServiceOptions?: RoomServiceOptions
}

export interface ScheduleAgentState {
  readonly index: number
  readonly agentId: string
  readonly groupId: string
  readonly phase: ScheduleAgentPhase
  readonly status: ScheduleAgentStatus
  readonly targetOccurrenceIndex: number | null
  readonly targetRecordId: string | null
  readonly targetPointId: string | null
  readonly insideOccurrenceIndex: number | null
  readonly insidePointId: string | null
  readonly exitRequested: boolean
  readonly anchorPointId: string
}

export interface ScheduleInitialPhysicsState extends ScheduleInitialAgentArrays {
  readonly goalPointIds: (string | null)[]
}

export interface ScheduleAdvanceResult {
  readonly timeMs: number
  /** Маска для PhysicsWorld.step: 0 — агент внутри помещения. */
  readonly activeMask: Uint8Array
  /** Цели для sampleNavigationDirections / PhysicsWorld. */
  readonly goalPointIds: (string | null)[]
  /** Безопасные позиции выходов, которые нужно применить к физике. */
  readonly exitPlacements: readonly ScheduleExitPlacement[]
  readonly events: readonly RoomEvent[]
  readonly unreachableAgentCount: number
  readonly unreachableAgentIds: readonly number[]
}

export interface SchedulePositionSnapshot {
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
}

interface GroupPlan {
  readonly occurrences: ScheduleOccurrence[]
  readonly legLengths: (number | null)[]
}

interface AgentRuntime {
  readonly agent: ScheduleAgent
  readonly plan: GroupPlan
  phase: ScheduleAgentPhase
  status: ScheduleAgentStatus
  targetIndex: number | null
  insideIndex: number | null
  insidePointId: string | null
  exitRequested: boolean
  anchorPointId: string
}

function validatePathTimeMargin(value: number): number {
  if (!isSupportedNumber(value) || value <= 0) {
    throw new RangeError('Запас времени пути должен быть положительным конечным числом')
  }
  return value
}

/**
 * Детерминированный планировщик расписаний и виртуальных помещений.
 *
 * Компонент не зависит от UI, рендера и конкретного класса навигации:
 * навигация используется через узкий контракт `getRouteLength`. Длины
 * маршрутов между точками кэшируются по объекту навигации и релевантным
 * параметрам. Дверь помещения принимает агента по фактическому радиусу,
 * а выход размещает агента в безопасной точке с проверкой карты и соседей.
 */
export class ScheduleRoomController {
  readonly map: MapEntity
  readonly schedule: ScheduleEntity
  readonly agents: readonly ScheduleAgent[]
  readonly rooms: RoomService
  readonly period: ExperimentPeriod
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly pathTimeMargin: number

  private navigation: ScheduleNavigationSource
  private readonly routeCache = new RouteLengthCache()
  private readonly pointsById: Map<string, MapPoint>
  private readonly groupPlans = new Map<string, GroupPlan>()
  private readonly bindingStartPointIds = new Map<string, string>()
  private readonly runtimes: AgentRuntime[]
  private readonly radiusArray: Float64Array
  private readonly waitEstimator: ScheduleWaitEstimator | undefined
  private readonly unreachableAgents = new Set<number>()
  private readonly initialGoalPointIds: (string | null)[]
  private readonly initialActiveMask: Uint8Array
  private lastTimeMs: number

  constructor(input: ScheduleControllerInput) {
    this.map = input.map
    this.schedule = input.schedule
    this.navigation = input.navigation
    this.period = input.period ?? input.schedule.experiment
    const periodStartMs = tryParseLocalDateTime(this.period.start)
    const periodEndMs = tryParseLocalDateTime(this.period.end)
    if (
      periodStartMs === null ||
      periodEndMs === null ||
      periodStartMs >= periodEndMs
    ) {
      throw new RangeError('Некорректный период запуска расписания')
    }
    this.periodStartMs = periodStartMs
    this.periodEndMs = periodEndMs
    this.pathTimeMargin = validatePathTimeMargin(
      input.pathTimeMargin ??
        input.schedule.settings?.pathTimeMargin ??
        DEFAULT_PATH_TIME_MARGIN,
    )
    this.waitEstimator = input.waitEstimator
    this.pointsById = new Map(
      input.map.points.map((point) => [point.id, point]),
    )
    this.agents = createScheduleAgents({
      map: input.map,
      schedule: input.schedule,
      groups: input.groups,
    })
    this.radiusArray = new Float64Array(this.agents.length)
    this.agents.forEach((agent, index) => {
      this.radiusArray[index] = agent.radiusM
    })
    this.rooms = new RoomService({
      map: input.map,
      options: input.roomServiceOptions,
    })
    this.lastTimeMs = periodStartMs

    const occurrences = expandScheduleOccurrences(input.schedule, this.period)
    const occurrencesByGroup = groupOccurrencesByGroup(occurrences)
    for (const binding of input.schedule.groupBindings) {
      this.bindingStartPointIds.set(binding.groupId, binding.startPointId)
      const groupOccurrences = occurrencesByGroup.get(binding.groupId) ?? []
      const plan: GroupPlan = {
        occurrences: groupOccurrences,
        legLengths: new Array<number | null>(groupOccurrences.length).fill(null),
      }
      this.groupPlans.set(binding.groupId, plan)
      this.recomputeLegLengths(binding.groupId)
    }

    this.runtimes = this.agents.map((agent) => {
      const plan = this.groupPlans.get(agent.groupId)
      if (!plan) {
        throw new RangeError(`Нет плана записей для группы «${agent.groupId}»`)
      }
      const runtime: AgentRuntime = {
        agent,
        plan,
        phase: 'on-map',
        status: 'waiting',
        targetIndex: null,
        insideIndex: null,
        insidePointId: null,
        exitRequested: false,
        anchorPointId: agent.startPointId,
      }
      this.initializeOnMap(runtime, periodStartMs)
      return runtime
    })

    this.initialActiveMask = new Uint8Array(this.agents.length)
    this.initialActiveMask.fill(1)
    this.initialGoalPointIds = this.runtimes.map((runtime) =>
      this.targetPointId(runtime),
    )
  }

  get unreachableAgentCount(): number {
    return this.unreachableAgents.size
  }

  get unreachableAgentIds(): number[] {
    return [...this.unreachableAgents].sort((left, right) => left - right)
  }

  resetUnreachableCounter(): void {
    this.unreachableAgents.clear()
  }

  /** Меняет источник навигации и пересчитывает закэшированные длины. */
  setNavigation(navigation: ScheduleNavigationSource): void {
    if (navigation === this.navigation) return
    this.navigation = navigation
    for (const groupId of this.groupPlans.keys()) {
      this.recomputeLegLengths(groupId)
    }
    for (const runtime of this.runtimes) {
      if (runtime.phase !== 'on-map' || runtime.targetIndex === null) continue
      this.applyTargetStatus(runtime)
    }
  }

  getAgentState(agentIndex: number): ScheduleAgentState {
    const runtime = this.requireRuntime(agentIndex)
    return this.serializeAgentState(runtime)
  }

  getAgentStates(): ScheduleAgentState[] {
    return this.runtimes.map((runtime) => this.serializeAgentState(runtime))
  }

  /** Начальное состояние агентов: все в стартовых точках своих привязок. */
  getInitialPhysicsState(): ScheduleInitialPhysicsState {
    const initial = createInitialAgentArrays(this.agents)
    return {
      ...initial,
      goalPointIds: [...this.initialGoalPointIds],
    }
  }

  /** Текущая маска активности без продвижения модельного времени. */
  getCurrentActiveMask(): Uint8Array {
    const mask = new Uint8Array(this.agents.length)
    for (let index = 0; index < this.runtimes.length; index += 1) {
      mask[index] = this.runtimes[index]!.phase === 'inside' ? 0 : 1
    }
    return mask
  }

  advanceElapsed(
    elapsedSeconds: number,
    positions: SchedulePositionSnapshot,
  ): ScheduleAdvanceResult {
    if (!isSupportedNumber(elapsedSeconds) || elapsedSeconds < 0) {
      throw new RangeError('Прошедшее модельное время должно быть неотрицательным конечным числом')
    }
    return this.advanceAt(
      this.periodStartMs + elapsedSeconds * MS_PER_SECOND,
      positions,
    )
  }

  /**
   * Продвигает расписание и обслуживание помещений до локального времени
   * `timeMs`. Позиции агентов читаются из `positions` (SoA PhysicsWorld),
   * маска и цели возвращаются для следующего шага физики.
   */
  advanceAt(
    timeMs: number,
    positions: SchedulePositionSnapshot,
  ): ScheduleAdvanceResult {
    if (!isSupportedNumber(timeMs)) {
      throw new RangeError('Модельное время должно быть конечным числом')
    }
    if (timeMs < this.lastTimeMs) {
      throw new RangeError('Модельное время не может идти назад')
    }
    const count = this.runtimes.length
    if (positions.x.length < count || positions.y.length < count) {
      throw new RangeError('Массивы позиций короче числа агентов расписания')
    }
    for (let index = 0; index < count; index += 1) {
      if (this.runtimes[index]!.phase !== 'on-map') continue
      const px = positions.x[index]
      const py = positions.y[index]
      if (
        px === undefined ||
        py === undefined ||
        !isSupportedNumber(px) ||
        !isSupportedNumber(py)
      ) {
        throw new RangeError(
          `Координаты активного агента ${index} должны быть конечными числами`,
        )
      }
    }

    const preMask = new Uint8Array(count)
    for (let index = 0; index < count; index += 1) {
      preMask[index] = this.runtimes[index]!.phase === 'inside' ? 0 : 1
    }

    for (let index = 0; index < count; index += 1) {
      const runtime = this.runtimes[index]!
      if (runtime.phase === 'on-map') {
        this.syncOnMapTarget(runtime, timeMs)
        if (runtime.targetIndex === null) continue
        const occurrence = runtime.plan.occurrences[runtime.targetIndex]!
        const point = this.requirePoint(occurrence.destinationPointId)
        const px = positions.x[index]!
        const py = positions.y[index]!
        const dx = point.position.x - px
        const dy = point.position.y - py
        const radius = runtime.agent.radiusM
        if (dx * dx + dy * dy <= radius * radius) {
          this.rooms.requestEntry({
            agentIndex: index,
            pointId: point.id,
            timeMs,
            x: px,
            y: py,
            radiusM: radius,
          })
        }
      } else if (!runtime.exitRequested && runtime.insideIndex !== null) {
        const nextIndex = runtime.insideIndex + 1
        if (
          nextIndex < runtime.plan.occurrences.length &&
          timeMs >= this.departureTimeMs(runtime, nextIndex, timeMs)
        ) {
          const status = this.rooms.requestExit(index, timeMs)
          if (status === 'queued' || status === 'already-pending') {
            runtime.exitRequested = true
          }
        }
      }
    }

    const roomResult = this.rooms.advance(timeMs, {
      x: positions.x,
      y: positions.y,
      radiusM: this.radiusArray,
      active: preMask,
    })

    const exitPlacements: ScheduleExitPlacement[] = []
    for (const event of roomResult.events) {
      const runtime = this.runtimes[event.agentIndex]
      if (!runtime) continue
      if (event.kind === 'entry') {
        if (runtime.phase !== 'on-map') continue
        runtime.phase = 'inside'
        runtime.insideIndex = runtime.targetIndex
        runtime.insidePointId = event.pointId
        runtime.targetIndex = null
        runtime.status = 'inside'
        runtime.exitRequested = false
        runtime.anchorPointId = event.pointId
      } else {
        if (runtime.phase !== 'inside') continue
        const previousInsideIndex = runtime.insideIndex
        const previousInsidePoint = runtime.insidePointId ?? event.pointId
        runtime.phase = 'on-map'
        runtime.exitRequested = false
        runtime.insideIndex = null
        runtime.insidePointId = null
        runtime.targetIndex = null
        runtime.status = 'waiting'
        runtime.anchorPointId = previousInsidePoint
        exitPlacements.push({
          agentIndex: event.agentIndex,
          x: event.x,
          y: event.y,
        })
        if (previousInsideIndex !== null) {
          const nextIndex = previousInsideIndex + 1
          if (nextIndex < runtime.plan.occurrences.length) {
            this.setTarget(runtime, nextIndex, event.timeMs)
          }
        }
      }
    }

    for (const runtime of this.runtimes) {
      if (runtime.phase === 'on-map') {
        this.syncOnMapTarget(runtime, timeMs)
      }
    }

    const activeMask = new Uint8Array(count)
    const goalPointIds = new Array<string | null>(count).fill(null)
    for (let index = 0; index < count; index += 1) {
      const runtime = this.runtimes[index]!
      if (runtime.phase === 'inside') {
        activeMask[index] = 0
      } else {
        activeMask[index] = 1
        goalPointIds[index] = this.targetPointId(runtime)
      }
    }
    this.lastTimeMs = timeMs
    return {
      timeMs,
      activeMask,
      goalPointIds,
      exitPlacements,
      events: roomResult.events,
      unreachableAgentCount: this.unreachableAgentCount,
      unreachableAgentIds: this.unreachableAgentIds,
    }
  }

  private initializeOnMap(runtime: AgentRuntime, timeMs: number): void {
    runtime.phase = 'on-map'
    runtime.status = 'waiting'
    runtime.targetIndex = null
    runtime.insideIndex = null
    runtime.insidePointId = null
    runtime.exitRequested = false
    runtime.anchorPointId = runtime.agent.startPointId
    const target = this.resolveInitialOccurrence(runtime, timeMs)
    if (target !== null) {
      this.setTarget(runtime, target, timeMs)
    }
  }

  private resolveInitialOccurrence(
    runtime: AgentRuntime,
    timeMs: number,
  ): number | null {
    const occurrences = runtime.plan.occurrences
    if (occurrences.length === 0) return null
    let current = -1
    for (let index = 0; index < occurrences.length; index += 1) {
      const occurrence = occurrences[index]!
      if (occurrence.startMs <= timeMs && timeMs < occurrence.endMs) {
        current = index
        break
      }
    }
    if (current >= 0) {
      const next = current + 1
      if (
        next < occurrences.length &&
        timeMs >= this.departureTimeMs(runtime, next, timeMs)
      ) {
        return next
      }
      return current
    }
    for (let index = 0; index < occurrences.length; index += 1) {
      const occurrence = occurrences[index]!
      if (occurrence.endMs <= timeMs) continue
      if (timeMs >= this.departureTimeMs(runtime, index, timeMs)) {
        return index
      }
      return null
    }
    return null
  }

  private syncOnMapTarget(runtime: AgentRuntime, timeMs: number): void {
    const occurrences = runtime.plan.occurrences
    if (runtime.targetIndex === null) {
      for (let index = 0; index < occurrences.length; index += 1) {
        const occurrence = occurrences[index]!
        if (occurrence.endMs <= timeMs) continue
        if (timeMs >= this.departureTimeMs(runtime, index, timeMs)) {
          this.setTarget(runtime, index, timeMs)
        }
        return
      }
      return
    }
    while (runtime.targetIndex + 1 < occurrences.length) {
      const next = runtime.targetIndex + 1
      if (timeMs < this.departureTimeMs(runtime, next, timeMs)) break
      this.setTarget(runtime, next, timeMs)
    }
  }

  private setTarget(
    runtime: AgentRuntime,
    occurrenceIndex: number,
    _timeMs: number,
  ): void {
    if (runtime.targetIndex !== occurrenceIndex) {
      this.rooms.cancelEntry(runtime.agent.index)
    }
    runtime.targetIndex = occurrenceIndex
    this.applyTargetStatus(runtime)
  }

  private applyTargetStatus(runtime: AgentRuntime): void {
    const targetIndex = runtime.targetIndex
    if (targetIndex === null) {
      runtime.status = 'waiting'
      return
    }
    const occurrence = runtime.plan.occurrences[targetIndex]
    if (!occurrence) {
      runtime.status = 'waiting'
      return
    }
    const anchor = this.requirePoint(runtime.anchorPointId)
    const length = this.routeCache.getRouteLength(
      this.navigation,
      occurrence.destinationPointId,
      anchor.position,
    )
    if (length === null) {
      runtime.status = 'unreachable'
      this.unreachableAgents.add(runtime.agent.index)
    } else {
      runtime.status = 'moving'
    }
  }

  private departureTimeMs(
    runtime: AgentRuntime,
    occurrenceIndex: number,
    nowMs: number,
  ): number {
    const occurrence = runtime.plan.occurrences[occurrenceIndex]
    if (!occurrence) {
      throw new RangeError(`Запись ${occurrenceIndex} отсутствует в плане группы`)
    }
    const pathLengthM = runtime.plan.legLengths[occurrenceIndex] ?? null
    const travelSeconds =
      pathLengthM === null
        ? 0
        : (pathLengthM / runtime.agent.maxSpeedMps) * this.pathTimeMargin
    const waitSeconds = this.waitEstimator
      ? this.waitEstimator({
          agentIndex: runtime.agent.index,
          groupId: runtime.agent.groupId,
          occurrence,
          destinationPointId: occurrence.destinationPointId,
          arrivalMs: occurrence.startMs,
          nowMs,
          pathLengthM,
        })
      : this.rooms.estimateWaitSeconds(occurrence.destinationPointId, nowMs)
    if (!isSupportedNumber(waitSeconds) || waitSeconds < 0) {
      throw new RangeError(
        'Оценка ожидания очереди должна быть неотрицательным конечным числом',
      )
    }
    return (
      occurrence.startMs -
      (travelSeconds + waitSeconds) * MS_PER_SECOND
    )
  }

  private recomputeLegLengths(groupId: string): void {
    const plan = this.groupPlans.get(groupId)
    if (!plan) return
    const startPointId = this.bindingStartPointIds.get(groupId)
    if (!startPointId) return
    const pairLengths = new Map<string, number | null>()
    for (let index = 0; index < plan.occurrences.length; index += 1) {
      const occurrence = plan.occurrences[index]!
      const sourcePointId =
        index === 0 ? startPointId : plan.occurrences[index - 1]!.destinationPointId
      const source = this.requirePoint(sourcePointId)
      const destinationId = occurrence.destinationPointId
      const pairKey = `${sourcePointId}\u0000${destinationId}`
      let length: number | null
      if (pairLengths.has(pairKey)) {
        length = pairLengths.get(pairKey) ?? null
      } else {
        length = this.routeCache.getRouteLength(
          this.navigation,
          destinationId,
          source.position,
        )
        pairLengths.set(pairKey, length)
      }
      plan.legLengths[index] = length
    }
  }

  private targetPointId(runtime: AgentRuntime): string | null {
    if (runtime.targetIndex === null) return null
    return runtime.plan.occurrences[runtime.targetIndex]?.destinationPointId ?? null
  }

  private serializeAgentState(runtime: AgentRuntime): ScheduleAgentState {
    const target =
      runtime.targetIndex === null
        ? undefined
        : runtime.plan.occurrences[runtime.targetIndex]
    return {
      index: runtime.agent.index,
      agentId: runtime.agent.id,
      groupId: runtime.agent.groupId,
      phase: runtime.phase,
      status: runtime.status,
      targetOccurrenceIndex: runtime.targetIndex,
      targetRecordId: target?.recordId ?? null,
      targetPointId: target?.destinationPointId ?? null,
      insideOccurrenceIndex: runtime.insideIndex,
      insidePointId: runtime.insidePointId,
      exitRequested: runtime.exitRequested,
      anchorPointId: runtime.anchorPointId,
    }
  }

  private requirePoint(pointId: string): MapPoint {
    const point = this.pointsById.get(pointId)
    if (!point) {
      throw new RangeError(`Точка «${pointId}» не найдена на карте`)
    }
    return point
  }

  private requireRuntime(agentIndex: number): AgentRuntime {
    if (
      !Number.isSafeInteger(agentIndex) ||
      agentIndex < 0 ||
      agentIndex >= this.runtimes.length
    ) {
      throw new RangeError('Индекс агента выходит за пределы расписания')
    }
    return this.runtimes[agentIndex]!
  }
}

/** Структурно проверяет, что позиция старта поддерживается геометрией. */
export function isSupportedSchedulePosition(position: Vec2): boolean {
  return isSupportedPoint(position)
}
