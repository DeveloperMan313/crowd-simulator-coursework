import { AnalyticsSchema } from '@/models/analytics'
import type {
  AnalyticsEntity,
  AnalyticsZone,
  ZoneMetrics,
} from '@/models/analytics'
import type { ExperimentPeriod } from '@/models/schedule'
import { parseLocalDateTime, tryParseLocalDateTime } from '@/models/time'
import type {
  SimulationStepHooks,
  SimulationStepObservation,
} from '@/engine/core'

export type ZoneAnalyticsConfig = Omit<AnalyticsZone, 'metrics'>

export interface ZoneAnalyticsOptions {
  /** Стартовые зоны до первого шага наблюдения. */
  readonly zones?: readonly ZoneAnalyticsConfig[]
  /**
   * Модельное время начала наблюдения стартовых зон. По умолчанию
   * −Infinity: стартовые зоны наблюдают с первого переданного шага.
   */
  readonly initialObserveFromMs?: number
}

export interface ZoneAnalyticsReportMeta {
  readonly id: string
  readonly name: string
  readonly mapId: string
  readonly period: ExperimentPeriod
}

export interface ZoneAnalyticsSummary {
  readonly config: ZoneAnalyticsConfig
  readonly metrics: ZoneMetrics
  /** Среднее время завершённого посещения, с; 0, если завершённых нет. */
  readonly averageVisitDurationS: number
  /** Фактически пронаблюдённое время зоны в пределах окна, с. */
  readonly observedDurationS: number
}

/**
 * Снимок состояния агентов в модельный момент времени. Массивы читаются и
 * копируются в собственные буферы накопителя; ссылки не сохраняются.
 */
export interface ZoneObservationSeed {
  readonly modelTimeMs: number
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly vx: ArrayLike<number>
  readonly vy: ArrayLike<number>
  /** Маска активности: 1 — агент на карте, иное значение — неактивен. */
  readonly active: ArrayLike<number>
}

interface ZoneState {
  readonly config: ZoneAnalyticsConfig
  readonly windowFromMs: number
  readonly windowToMs: number
  readonly rect: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  readonly areaM2: number
  observeFromMs: number
  regionStartMs: number
  /** Время последнего учтённого снимка (seed или конца шага). */
  lastStateTimeMs: number | null
  lastAgentCount: number
  inside: Uint8Array
  speedMps: Float64Array
  hasObservedEntrance: Uint8Array
  enteredAtMs: Float64Array
  occupancyMs: number
  observedMs: number
  speedMs: number
  peakCount: number
  entrances: number
  exits: number
  durationsS: number[]
}

function requireFinite(value: number, label: string): number {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} должно быть конечным числом`)
  }
  return value
}

function parseWindowFrom(value: string): number {
  const parsed = tryParseLocalDateTime(value)
  if (parsed === null) {
    throw new RangeError(`Некорректное начало окна наблюдения: ${value}`)
  }
  return parsed
}

function parseWindowTo(value: string): number {
  const parsed = tryParseLocalDateTime(value)
  if (parsed === null) {
    throw new RangeError(`Некорректный конец окна наблюдения: ${value}`)
  }
  return parsed
}

function normalizeConfig(config: ZoneAnalyticsConfig): ZoneAnalyticsConfig {
  const { rect, observationWindow } = config
  requireFinite(rect.x, 'rect.x')
  requireFinite(rect.y, 'rect.y')
  const width = requireFinite(rect.width, 'rect.width')
  const height = requireFinite(rect.height, 'rect.height')
  if (width <= 0 || height <= 0) {
    throw new RangeError('Размеры зоны должны быть строго положительными')
  }
  const from = parseWindowFrom(observationWindow.from)
  const to = parseWindowTo(observationWindow.to)
  if (from >= to) {
    throw new RangeError('Конец окна наблюдения должен быть позже начала')
  }
  return {
    id: config.id,
    name: config.name,
    rect: {
      x: rect.x,
      y: rect.y,
      width,
      height,
    },
    observationWindow: {
      from: observationWindow.from,
      to: observationWindow.to,
    },
  }
}

function createZoneState(
  config: ZoneAnalyticsConfig,
  observeFromMs: number,
): ZoneState {
  const normalized = normalizeConfig(config)
  const windowFromMs = parseLocalDateTime(normalized.observationWindow.from)
  const windowToMs = parseLocalDateTime(normalized.observationWindow.to)
  return {
    config: normalized,
    windowFromMs,
    windowToMs,
    rect: normalized.rect,
    areaM2: normalized.rect.width * normalized.rect.height,
    observeFromMs,
    regionStartMs: Math.max(observeFromMs, windowFromMs),
    lastStateTimeMs: null,
    lastAgentCount: 0,
    inside: new Uint8Array(0),
    speedMps: new Float64Array(0),
    hasObservedEntrance: new Uint8Array(0),
    enteredAtMs: new Float64Array(0),
    occupancyMs: 0,
    observedMs: 0,
    speedMs: 0,
    peakCount: 0,
    entrances: 0,
    exits: 0,
    durationsS: [],
  }
}

function ensureCapacity(zone: ZoneState, count: number): void {
  if (count < zone.lastAgentCount) {
    zone.inside.fill(0, count)
    zone.speedMps.fill(0, count)
    zone.hasObservedEntrance.fill(0, count)
  }
  zone.lastAgentCount = count
  if (count <= zone.inside.length) return
  const inside = new Uint8Array(count)
  const speedMps = new Float64Array(count)
  const hasObservedEntrance = new Uint8Array(count)
  const enteredAtMs = new Float64Array(count)
  inside.set(zone.inside)
  speedMps.set(zone.speedMps)
  hasObservedEntrance.set(zone.hasObservedEntrance)
  enteredAtMs.set(zone.enteredAtMs)
  zone.inside = inside
  zone.speedMps = speedMps
  zone.hasObservedEntrance = hasObservedEntrance
  zone.enteredAtMs = enteredAtMs
}

function validateObservationSeed(seed: ZoneObservationSeed): number {
  requireFinite(seed.modelTimeMs, 'seed.modelTimeMs')
  const count = seed.x.length
  if (
    seed.y.length !== count ||
    seed.vx.length !== count ||
    seed.vy.length !== count ||
    seed.active.length !== count
  ) {
    throw new RangeError(
      'Длины массивов x, y, vx, vy и active должны совпадать',
    )
  }
  return count
}

function applySeedToZone(
  zone: ZoneState,
  seed: ZoneObservationSeed,
  count: number,
): void {
  ensureCapacity(zone, count)
  for (let index = 0; index < count; index += 1) {
    const x = seed.x[index]!
    const y = seed.y[index]!
    const isInside =
      seed.active[index] === 1 && inRect(zone, x, y)
    zone.inside[index] = isInside ? 1 : 0
    zone.hasObservedEntrance[index] = 0
    zone.enteredAtMs[index] = 0
    zone.speedMps[index] = isInside
      ? Math.hypot(seed.vx[index]!, seed.vy[index]!)
      : 0
  }
  zone.lastStateTimeMs = seed.modelTimeMs
}

function inRect(
  zone: ZoneState,
  x: number,
  y: number,
): boolean {
  const { rect } = zone
  // Полуоткрытый прямоугольник [x, x + width) × [y, y + height):
  // левая и нижняя границы включены, правая и верхняя — нет.
  return (
    x >= rect.x &&
    x < rect.x + rect.width &&
    y >= rect.y &&
    y < rect.y + rect.height
  )
}

interface PreparedRoomEvent {
  readonly kind: 'entry' | 'exit'
  readonly agentIndex: number
  readonly timeMs: number
  readonly x: number
  readonly y: number
  readonly order: number
}

function prepareRoomEvents(
  observation: SimulationStepObservation,
): readonly PreparedRoomEvent[] {
  const roomEvents = observation.roomEvents
  if (roomEvents.length === 0) return []
  let placements: Map<number, { readonly x: number; readonly y: number }> | null =
    null
  if (observation.exitPlacements.length > 0) {
    placements = new Map()
    for (const placement of observation.exitPlacements) {
      placements.set(placement.agentIndex, {
        x: placement.x,
        y: placement.y,
      })
    }
  }
  const count = observation.state.x.length
  const prepared: PreparedRoomEvent[] = []
  for (let order = 0; order < roomEvents.length; order += 1) {
    const event = roomEvents[order]!
    if (
      !Number.isFinite(event.timeMs) ||
      event.timeMs > observation.timeEndMs ||
      !Number.isInteger(event.agentIndex) ||
      event.agentIndex < 0 ||
      event.agentIndex >= count
    ) {
      continue
    }
    let x = 0
    let y = 0
    if (event.kind === 'exit') {
      const placement = placements?.get(event.agentIndex)
      x =
        typeof event.x === 'number' && Number.isFinite(event.x)
          ? event.x
          : placement?.x ?? observation.state.x[event.agentIndex]!
      y =
        typeof event.y === 'number' && Number.isFinite(event.y)
          ? event.y
          : placement?.y ?? observation.state.y[event.agentIndex]!
    }
    prepared.push({
      kind: event.kind,
      agentIndex: event.agentIndex,
      timeMs: event.timeMs,
      x,
      y,
      order,
    })
  }
  if (prepared.length < 2) return prepared
  return prepared.sort(
    (left, right) =>
      left.timeMs - right.timeMs || left.order - right.order,
  )
}

function integrateZoneInterval(
  zone: ZoneState,
  startMs: number,
  endMs: number,
  insideCount: number,
  speedSum: number,
): void {
  const segmentStart = Math.max(startMs, zone.regionStartMs)
  const segmentEnd = Math.min(endMs, zone.windowToMs)
  if (segmentEnd <= segmentStart) return
  const overlapMs = segmentEnd - segmentStart
  zone.observedMs += overlapMs
  zone.occupancyMs += insideCount * overlapMs
  zone.speedMs += speedSum * overlapMs
  if (insideCount > zone.peakCount) zone.peakCount = insideCount
}

function registerZoneTransition(
  zone: ZoneState,
  index: number,
  wasInside: boolean,
  isInside: boolean,
  eventTimeMs: number,
): void {
  if (wasInside === isInside) return
  const eventInRegion =
    eventTimeMs >= zone.regionStartMs && eventTimeMs < zone.windowToMs
  if (!wasInside && isInside) {
    if (eventInRegion) {
      zone.entrances += 1
      zone.hasObservedEntrance[index] = 1
      zone.enteredAtMs[index] = eventTimeMs
    } else {
      zone.hasObservedEntrance[index] = 0
    }
    return
  }
  if (eventInRegion) {
    zone.exits += 1
    if (zone.hasObservedEntrance[index] === 1) {
      const durationMs = Math.max(
        0,
        eventTimeMs - zone.enteredAtMs[index]!,
      )
      zone.durationsS.push(durationMs / 1000)
    }
  }
  zone.hasObservedEntrance[index] = 0
}

function cloneMetrics(zone: ZoneState): ZoneMetrics {
  return {
    averageDensity:
      zone.observedMs > 0
        ? zone.occupancyMs / (zone.areaM2 * zone.observedMs)
        : 0,
    peakDensity: zone.peakCount / zone.areaM2,
    completedVisits: zone.durationsS.length,
    completedVisitDurationsS: [...zone.durationsS],
    entrances: zone.entrances,
    exits: zone.exits,
    averageSpeedMps:
      zone.occupancyMs > 0 ? zone.speedMs / zone.occupancyMs : 0,
  }
}

function cloneConfig(zone: ZoneState): ZoneAnalyticsConfig {
  return {
    id: zone.config.id,
    name: zone.config.name,
    rect: { ...zone.config.rect },
    observationWindow: { ...zone.config.observationWindow },
  }
}

/**
 * Детерминированный накопитель агрегатов по прямоугольным зонам.
 * Хранит только итоговые суммы и незавершённые визиты, без временных рядов.
 *
 * Правила граничных случаев:
 * - центр агента внутри полуоткрытого прямоугольника [x, x+w) × [y, y+h);
 * - агент учитывается только при activeMask[i] === 1; неактивный (в помещении)
 *   считается находящимся вне зоны;
 * - onStep передаёт физические координаты на конец шага timeEndMs. Обычный
 *   пространственный переход вход/выход регистрируется на границе timeEndMs;
 * - события помещений roomEvents меняют активность/положение в свой exact
 *   timeMs (вход — неактивен, выход — активен в позиции размещения), поэтому
 *   шаг делится на подинтервалы для занятости, скоростей и границ окна;
 * - окно наблюдения и период зоны полуоткрытые: [from, to) и [start, end):
 *   переход ровно в from учитывается, ровно в to — нет;
 * - вход/выход засчитывается только внутри окна и после начала наблюдения зоны;
 * - агент, уже находящийся в зоне при seed/старте наблюдения/окна, даёт
 *   незавершённый визит без засчитанного входа; выход из такого визита
 *   считается, но не образует завершённый проход;
 * - завершённый проход требует входа и последующего выхода внутри окна;
 *   повторный вход открывает новый визит;
 * - T — фактическая длительность пересечения переданных шагов с окном и
 *   началом наблюдения зоны; средняя скорость взвешена по агентам-времени.
 * - без seed первый шаг инициализирует базовую занятость из своего конечного
 *   состояния на начале шага (совместимый резерв, без ложного входа).
 */
export class ZoneAnalyticsAccumulator {
  private readonly zones = new Map<string, ZoneState>()
  private lastModelTimeMs: number | null = null

  constructor(options: ZoneAnalyticsOptions = {}) {
    const observeFrom = options.initialObserveFromMs ?? Number.NEGATIVE_INFINITY
    if (Number.isNaN(observeFrom)) {
      throw new RangeError('initialObserveFromMs не может быть NaN')
    }
    for (const config of options.zones ?? []) {
      if (this.zones.has(config.id)) {
        throw new RangeError(`Повторяющийся идентификатор зоны: ${config.id}`)
      }
      this.zones.set(config.id, createZoneState(config, observeFrom))
    }
  }

  /** Последнее известное модельное время шага или seedObservation. */
  get currentModelTimeMs(): number | null {
    return this.lastModelTimeMs
  }

  /**
   * Задаёт базовое состояние агентов на модельный момент. Копирует значения
   * x/y/vx/vy/active в собственные буферы, не удерживая переданные массивы.
   * Без zoneId применяется ко всем активным на этот момент зонам; с zoneId —
   * только к указанной зоне (например, после upsertZone на паузе).
   */
  seedObservation(seed: ZoneObservationSeed, zoneId?: string): void {
    const timeMs = requireFinite(seed.modelTimeMs, 'seed.modelTimeMs')
    const count = validateObservationSeed(seed)
    if (this.lastModelTimeMs !== null && timeMs < this.lastModelTimeMs) {
      throw new RangeError(
        'Нельзя задать начальное состояние раньше последнего известного модельного времени',
      )
    }
    if (zoneId !== undefined) {
      const zone = this.zones.get(zoneId)
      if (!zone) {
        throw new RangeError(`Зона «${zoneId}» не найдена`)
      }
      if (timeMs < zone.observeFromMs) {
        throw new RangeError(
          'Нельзя задать начальное состояние зоны раньше начала её наблюдения',
        )
      }
      applySeedToZone(zone, seed, count)
      this.lastModelTimeMs = timeMs
      return
    }
    for (const zone of this.zones.values()) {
      if (timeMs < zone.observeFromMs) continue
      applySeedToZone(zone, seed, count)
    }
    this.lastModelTimeMs = timeMs
  }

  /**
   * Подключение к SimulationStepHooks. Подходит для SimulationRun и
   * SimulationWorkerRuntime, в том числе при выключенном рендере.
   */
  createStepHook(): SimulationStepHooks {
    return {
      onStep: (observation: SimulationStepObservation) => {
        this.observeStep(observation)
      },
    }
  }

  /** Учитывает один завершённый модельный шаг, включая события помещений. */
  observeStep(observation: SimulationStepObservation): void {
    this.lastModelTimeMs = observation.timeEndMs
    const count = observation.state.x.length
    const roomEvents = prepareRoomEvents(observation)
    for (const zone of this.zones.values()) {
      this.observeZoneStep(zone, observation, count, roomEvents)
    }
  }

  /**
   * Добавляет зону или заменяет существующую с тем же ID. Метрики только этой
   * зоны сбрасываются, наблюдение начинается с currentTimeMs; остальные зоны
   * не изменяются. Прошедшие шаги не пересчитываются. На паузе после
   * создания/сброса передайте актуальный снимок через
   * seedObservation(seed, config.id).
   */
  upsertZone(config: ZoneAnalyticsConfig, currentTimeMs: number): void {
    const from = requireFinite(currentTimeMs, 'currentTimeMs')
    if (this.lastModelTimeMs !== null && from < this.lastModelTimeMs) {
      throw new RangeError(
        'Нельзя начать наблюдение зоны раньше последнего завершённого шага',
      )
    }
    this.zones.set(config.id, createZoneState(config, from))
  }

  /** Удаляет зону, не затрагивая метрики остальных зон. */
  removeZone(zoneId: string): boolean {
    return this.zones.delete(zoneId)
  }

  /** Возвращает копию сводки по зоне или undefined, если зоны нет. */
  getZoneSummary(zoneId: string): ZoneAnalyticsSummary | undefined {
    const zone = this.zones.get(zoneId)
    if (!zone) return undefined
    const metrics = cloneMetrics(zone)
    return {
      config: cloneConfig(zone),
      metrics,
      averageVisitDurationS:
        zone.durationsS.length > 0
          ? zone.durationsS.reduce((sum, duration) => sum + duration, 0) /
            zone.durationsS.length
          : 0,
      observedDurationS: zone.observedMs / 1000,
    }
  }

  listZoneSummaries(): readonly ZoneAnalyticsSummary[] {
    const summaries: ZoneAnalyticsSummary[] = []
    for (const zoneId of this.zones.keys()) {
      const summary = this.getZoneSummary(zoneId)
      if (summary) summaries.push(summary)
    }
    return summaries
  }

  /** Собирает версионируемо-совместимый отчёт AnalyticsEntity без временных рядов. */
  buildReport(meta: ZoneAnalyticsReportMeta): AnalyticsEntity {
    const zones = []
    for (const zone of this.zones.values()) {
      zones.push({
        id: zone.config.id,
        name: zone.config.name,
        rect: { ...zone.config.rect },
        observationWindow: { ...zone.config.observationWindow },
        metrics: cloneMetrics(zone),
      })
    }
    return AnalyticsSchema.parse({
      id: meta.id,
      name: meta.name,
      mapId: meta.mapId,
      period: { start: meta.period.start, end: meta.period.end },
      zones,
    })
  }

  private observeZoneStep(
    zone: ZoneState,
    observation: SimulationStepObservation,
    count: number,
    roomEvents: readonly PreparedRoomEvent[],
  ): void {
    const stepStart = observation.timeStartMs
    const stepEnd = observation.timeEndMs
    if (stepEnd <= zone.observeFromMs) return
    if (stepStart >= zone.windowToMs) return

    ensureCapacity(zone, count)
    const { x, y, vx, vy } = observation.state
    const activeMask = observation.activeMask

    if (zone.lastStateTimeMs === null) {
      // Совместимый резерв без seed: конечное состояние первого шага
      // принимается базовым на начале шага, без регистрации ложного входа.
      for (let index = 0; index < count; index += 1) {
        const isInside =
          activeMask[index] === 1 && inRect(zone, x[index]!, y[index]!)
        zone.inside[index] = isInside ? 1 : 0
        zone.hasObservedEntrance[index] = 0
        zone.enteredAtMs[index] = 0
        zone.speedMps[index] = isInside
          ? Math.hypot(vx[index]!, vy[index]!)
          : 0
      }
      zone.lastStateTimeMs = stepStart
    }

    const timelineStart = Math.max(zone.lastStateTimeMs, stepStart)
    let insideCount = 0
    let speedSum = 0
    for (let index = 0; index < count; index += 1) {
      if (zone.inside[index] === 1) {
        insideCount += 1
        speedSum += zone.speedMps[index]!
      }
    }

    let cursor = timelineStart
    for (const event of roomEvents) {
      if (event.timeMs < zone.observeFromMs) continue
      if (event.timeMs > stepEnd) break
      if (event.timeMs > cursor) {
        integrateZoneInterval(
          zone,
          cursor,
          event.timeMs,
          insideCount,
          speedSum,
        )
        cursor = event.timeMs
      }
      const index = event.agentIndex
      const wasInside = zone.inside[index] === 1
      const oldSpeed = zone.speedMps[index]!
      let isInside = false
      let newSpeed = 0
      if (event.kind === 'exit') {
        isInside = inRect(zone, event.x, event.y)
        // Размещение выхода задаёт состояние в момент события: скорость
        // сбрасывается физикой, конец шага даст новую скорость на границе.
        newSpeed = 0
      }
      registerZoneTransition(
        zone,
        index,
        wasInside,
        isInside,
        event.timeMs,
      )
      if (wasInside) {
        insideCount -= 1
        speedSum -= oldSpeed
      }
      zone.inside[index] = isInside ? 1 : 0
      zone.speedMps[index] = newSpeed
      if (isInside) {
        insideCount += 1
        speedSum += newSpeed
      }
    }

    if (cursor < stepEnd) {
      integrateZoneInterval(zone, cursor, stepEnd, insideCount, speedSum)
    }

    for (let index = 0; index < count; index += 1) {
      const wasInside = zone.inside[index] === 1
      const isInside =
        activeMask[index] === 1 && inRect(zone, x[index]!, y[index]!)
      registerZoneTransition(zone, index, wasInside, isInside, stepEnd)
      zone.inside[index] = isInside ? 1 : 0
      zone.speedMps[index] = isInside
        ? Math.hypot(vx[index]!, vy[index]!)
        : 0
    }
    zone.lastStateTimeMs = stepEnd
  }

}

export function createZoneAnalytics(
  options: ZoneAnalyticsOptions = {},
): ZoneAnalyticsAccumulator {
  return new ZoneAnalyticsAccumulator(options)
}
