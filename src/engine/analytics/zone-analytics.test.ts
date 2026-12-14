import { describe, expect, it } from 'vitest'
import { AnalyticsSchema } from '@/models/analytics'
import {
  createAnalyticsDocument,
  serializeExchangeDocument,
} from '@/models/documents'
import { parseLocalDateTime } from '@/models/time'
import type { SimulationStepObservation } from '@/engine/core'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { SIMULATION_PROTOCOL_VERSION } from '@/engine/worker/protocol'
import {
  SimulationWorkerRuntime,
  type SimulationWorkerTimer,
} from '@/engine/worker/simulation-worker'
import {
  ZoneAnalyticsAccumulator,
  type ZoneAnalyticsConfig,
} from './zone-analytics'

const BASE_MS = parseLocalDateTime('2026-05-01T09:00')

interface SyntheticAgent {
  readonly x: number
  readonly y: number
  readonly vx?: number
  readonly vy?: number
  readonly active?: boolean
}

function makeObservation(
  step: number,
  dtSeconds: number,
  agents: readonly SyntheticAgent[],
): SimulationStepObservation {
  const stepMs = dtSeconds * 1000
  const timeStartMs = BASE_MS + step * stepMs
  const timeEndMs = timeStartMs + stepMs
  return {
    completedSteps: step + 1,
    stepIndex: step,
    dtSeconds,
    timeStartMs,
    timeEndMs,
    modelTimeMs: timeEndMs,
    seed: 0,
    state: {
      x: Float64Array.from(agents, (agent) => agent.x),
      y: Float64Array.from(agents, (agent) => agent.y),
      vx: Float64Array.from(agents, (agent) => agent.vx ?? 0),
      vy: Float64Array.from(agents, (agent) => agent.vy ?? 0),
    },
    activeMask: Uint8Array.from(agents, (agent) =>
      agent.active === false ? 0 : 1,
    ),
    goalPointIds: agents.map(() => null),
    roomEvents: [],
    exitPlacements: [],
  }
}

function makeZone(
  overrides: Partial<ZoneAnalyticsConfig> = {},
): ZoneAnalyticsConfig {
  return {
    id: 'zone-1',
    name: 'Зона 1',
    rect: { x: 0, y: 0, width: 5, height: 2 },
    observationWindow: {
      from: '2026-05-01T09:00',
      to: '2026-05-01T09:01',
    },
    ...overrides,
  }
}

function reportMeta() {
  return {
    id: 'analytics-1',
    name: 'Отчёт',
    mapId: 'map-1',
    period: {
      start: '2026-05-01T09:00',
      end: '2026-05-01T09:01',
    },
  }
}

class ManualTimer implements SimulationWorkerTimer {
  private nowMs = 0
  private nextId = 1
  private readonly tasks = new Map<
    number,
    { readonly dueMs: number; readonly callback: () => void }
  >()

  setTimeout(
    callback: () => void,
    delayMs: number,
  ): ReturnType<typeof setTimeout> {
    const id = this.nextId
    this.nextId += 1
    this.tasks.set(id, {
      dueMs: this.nowMs + Math.max(0, delayMs),
      callback,
    })
    return id as unknown as ReturnType<typeof setTimeout>
  }

  clearTimeout(handle: ReturnType<typeof setTimeout>): void {
    this.tasks.delete(handle as unknown as number)
  }

  now(): number {
    return this.nowMs
  }

  advance(ms: number): void {
    const target = this.nowMs + Math.max(0, ms)
    for (let guard = 0; guard < 100_000; guard += 1) {
      let selectedId: number | null = null
      let selected:
        | { readonly dueMs: number; readonly callback: () => void }
        | null = null
      for (const [id, task] of this.tasks) {
        if (task.dueMs > target + 1e-9) continue
        if (
          !selected ||
          task.dueMs < selected.dueMs - 1e-12 ||
          (Math.abs(task.dueMs - selected.dueMs) <= 1e-12 &&
            id < (selectedId ?? Number.POSITIVE_INFINITY))
        ) {
          selected = task
          selectedId = id
        }
      }
      if (!selected || selectedId === null) break
      this.tasks.delete(selectedId)
      this.nowMs = Math.max(this.nowMs, selected.dueMs)
      selected.callback()
    }
    this.nowMs = Math.max(this.nowMs, target)
  }
}

describe('аналитический накопитель зон', () => {
  it('даёт среднюю 0,1 и пиковую 0,2 чел/м² для двух агентов за 5 из 10 секунд', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    const inside = { x: 1, y: 1, vx: 2 }
    const outside = { x: 10, y: 10 }
    for (let step = 0; step < 10; step += 1) {
      const agent = step < 5 ? inside : outside
      accumulator.observeStep(
        makeObservation(step, 1, [
          agent,
          { ...agent, vx: 4 },
        ]),
      )
    }

    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(10)
    expect(summary.metrics.averageDensity).toBeCloseTo(0.1, 12)
    expect(summary.metrics.peakDensity).toBeCloseTo(0.2, 12)
    expect(summary.metrics.averageSpeedMps).toBeCloseTo(3, 12)
    // Агенты уже внутри на старте наблюдения — незавершённый левый визит.
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(2)
    expect(summary.metrics.completedVisits).toBe(0)

    const report = accumulator.buildReport(reportMeta())
    expect(report.zones[0]!.metrics.averageDensity).toBeCloseTo(0.1, 12)
    expect(report.zones[0]!.metrics.peakDensity).toBeCloseTo(0.2, 12)
  })

  it('считает повторные посещения, отдельные входы/выходы, длительности и среднее', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    const inside = { x: 1, y: 1, vx: 1.5 }
    const outside = { x: 10, y: 10, vx: 1.5 }
    const path = [
      outside, // [0,1)
      inside, // вход в 1 с
      inside,
      outside, // выход в 3 с, длительность 2 с
      outside,
      inside, // вход в 5 с
      inside,
      inside,
      outside, // выход в 8 с, длительность 3 с
    ]
    path.forEach((agent, step) => {
      accumulator.observeStep(makeObservation(step, 1, [agent]))
    })

    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.metrics.entrances).toBe(2)
    expect(summary.metrics.exits).toBe(2)
    expect(summary.metrics.completedVisits).toBe(2)
    expect(summary.metrics.completedVisitDurationsS).toEqual([2, 3])
    expect(summary.averageVisitDurationS).toBe(2.5)
    expect(summary.metrics.averageSpeedMps).toBe(1.5)
    expect(summary.observedDurationS).toBe(9)
    expect(summary.metrics.averageDensity).toBeCloseTo(5 / 90, 12)
    expect(summary.metrics.peakDensity).toBeCloseTo(0.1, 12)
  })

  it('различает неполные визиты с левой и правой границ окна', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    const inside = { x: 1, y: 1 }
    const outside = { x: 10, y: 10 }
    for (let step = 0; step < 9; step += 1) {
      const leftIncomplete = step < 3 ? inside : outside
      const rightIncomplete = step < 3 ? outside : inside
      accumulator.observeStep(
        makeObservation(step, 1, [leftIncomplete, rightIncomplete]),
      )
    }

    const metrics = accumulator.getZoneSummary('zone-1')!.metrics
    expect(metrics.entrances).toBe(1)
    expect(metrics.exits).toBe(1)
    expect(metrics.completedVisits).toBe(0)
    expect(metrics.completedVisitDurationsS).toEqual([])
  })

  it('обрезает шаги по окну и считает фактическое T только пересечения', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({
          id: 'zone-1',
          observationWindow: {
            from: '2026-05-01T09:00',
            to: '2026-05-01T09:01',
          },
        }),
      ],
    })
    // Шаг 7 с: 9 шагов покрывают 63 с, но окно заканчивается на 60 с.
    for (let step = 0; step < 9; step += 1) {
      accumulator.observeStep(
        makeObservation(step, 7, [{ x: 1, y: 1, vx: 1 }]),
      )
    }
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(60)
    expect(summary.metrics.averageDensity).toBeCloseTo(1 / 10, 12)
    expect(summary.metrics.peakDensity).toBeCloseTo(0.1, 12)
  })

  it('учитывает переход до окна: агент уже внутри на левой границе окна', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({
          observationWindow: {
            from: '2026-05-01T09:01',
            to: '2026-05-01T09:02',
          },
        }),
      ],
    })
    const inside = { x: 1, y: 1 }
    const outside = { x: 10, y: 10 }
    for (let step = 0; step < 12; step += 1) {
      // Шаги по 7 с: шаг 8 [56,63) входит, шаг 11 [77,84) выходит.
      const agent = step >= 8 && step <= 10 ? inside : outside
      accumulator.observeStep(makeObservation(step, 7, [agent]))
    }
    const summary = accumulator.getZoneSummary('zone-1')!
    // Пересечение окна [60,120) с шагами 8..11: [60,63)+[63,70)+[70,77)+[77,84).
    expect(summary.observedDurationS).toBe(24)
    // Внутри [60,77): 17 с.
    expect(summary.metrics.averageDensity).toBeCloseTo(17 / (10 * 24), 12)
    // Вход был до окна (в 56 с), Exit в 77 с засчитан, но проход не завершён.
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(0)
  })

  it('не учитывает неактивных в помещении, закрывает и открывает визиты', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    const steps: SyntheticAgent[] = [
      { x: 10, y: 10 },
      { x: 1, y: 1, vx: 2, active: true }, // вход в 1 с
      { x: 1, y: 1, vx: 0, active: false }, // в помещении: выход в 2 с
      { x: 1, y: 1, vx: 0, active: false },
      { x: 1, y: 1, vx: 2, active: true }, // возврат на карту: вход в 4 с
      { x: 1, y: 1, vx: 2, active: true },
      { x: 10, y: 10, active: true }, // выход в 6 с
    ]
    steps.forEach((agent, step) => {
      accumulator.observeStep(
        makeObservation(step, 1, [
          agent,
          { x: 1, y: 1, vx: 100, active: false },
        ]),
      )
    })
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.metrics.entrances).toBe(2)
    expect(summary.metrics.exits).toBe(2)
    expect(summary.metrics.completedVisits).toBe(2)
    expect(summary.metrics.completedVisitDurationsS).toEqual([1, 2])
    expect(summary.metrics.averageSpeedMps).toBe(2)
    expect(summary.metrics.peakDensity).toBeCloseTo(0.1, 12)
  })

  it('использует центр агента и полуоткрытые границы прямоугольника', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({
          rect: { x: 0, y: 0, width: 10, height: 10 },
        }),
      ],
    })
    accumulator.observeStep(
      makeObservation(0, 1, [
        { x: 0, y: 0 }, // левая/нижняя границы включены
        { x: 5, y: 5 }, // внутри
        { x: 10, y: 5 }, // правая граница исключена
        { x: 5, y: 10 }, // верхняя граница исключена
        { x: -0.2, y: 5 }, // центр снаружи, хотя диск радиуса 1 пересёк бы край
      ]),
    )
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.metrics.peakDensity).toBeCloseTo(2 / 100, 12)
    expect(summary.metrics.averageDensity).toBeCloseTo(2 / 100, 12)
  })

  it('новая и изменённая зоны наблюдают с текущего времени, не сбрасывая другие', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({ id: 'a', name: 'A' }),
        makeZone({ id: 'b', name: 'B' }),
      ],
    })
    const inside = { x: 1, y: 1 }
    const outside = { x: 10, y: 10 }
    const before = [outside, inside, inside, outside, outside]
    before.forEach((agent, step) => {
      accumulator.observeStep(makeObservation(step, 1, [agent]))
    })
    const aBefore = accumulator.getZoneSummary('a')!

    accumulator.upsertZone(
      makeZone({ id: 'b', name: 'B изменена' }),
      BASE_MS + 5_000,
    )
    accumulator.upsertZone(
      makeZone({ id: 'c', name: 'C новая' }),
      BASE_MS + 5_000,
    )
    const after = [outside, inside, inside, outside]
    after.forEach((agent, index) => {
      accumulator.observeStep(makeObservation(index + 5, 1, [agent]))
    })

    const a = accumulator.getZoneSummary('a')!
    expect(aBefore.metrics.completedVisits).toBe(1)
    expect(a.metrics.completedVisits).toBe(2)
    expect(a.metrics.completedVisitDurationsS).toEqual([2, 2])
    expect(a.observedDurationS).toBe(9)

    const b = accumulator.getZoneSummary('b')!
    expect(b.metrics.completedVisits).toBe(1)
    expect(b.metrics.completedVisitDurationsS).toEqual([2])
    expect(b.metrics.entrances).toBe(1)
    expect(b.metrics.exits).toBe(1)
    expect(b.observedDurationS).toBe(4)
    expect(b.metrics.averageDensity).toBeCloseTo(2 / (10 * 4), 12)

    const c = accumulator.getZoneSummary('c')!
    expect(c.metrics.completedVisits).toBe(1)
    expect(c.metrics.completedVisitDurationsS).toEqual([2])
    expect(c.observedDurationS).toBe(4)
  })

  it('новая зона при агенте внутри не выдумывает вход и даёт незавершённый визит', () => {
    const accumulator = new ZoneAnalyticsAccumulator()
    accumulator.observeStep(
      makeObservation(0, 1, [{ x: 1, y: 1 }]),
    )
    accumulator.upsertZone(makeZone({ id: 'new-zone' }), BASE_MS + 1_000)
    accumulator.observeStep(
      makeObservation(1, 1, [{ x: 1, y: 1 }]),
    )
    accumulator.observeStep(
      makeObservation(2, 1, [{ x: 10, y: 10 }]),
    )
    const summary = accumulator.getZoneSummary('new-zone')!
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(0)
    expect(summary.observedDurationS).toBe(2)
  })

  it('отдаёт отчёт схемы Analytics без временных рядов и без общих ссылок', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    accumulator.observeStep(
      makeObservation(0, 1, [{ x: 1, y: 1, vx: 2 }]),
    )
    accumulator.observeStep(
      makeObservation(1, 1, [{ x: 10, y: 10 }]),
    )
    const report = accumulator.buildReport(reportMeta())
    expect(() => AnalyticsSchema.parse(report)).not.toThrow()
    expect(Object.keys(report).sort()).toEqual([
      'id',
      'mapId',
      'name',
      'period',
      'zones',
    ])
    expect(Object.keys(report.zones[0]!).sort()).toEqual([
      'id',
      'metrics',
      'name',
      'observationWindow',
      'rect',
    ])
    expect(Object.keys(report.zones[0]!.metrics).sort()).toEqual([
      'averageDensity',
      'averageSpeedMps',
      'completedVisitDurationsS',
      'completedVisits',
      'entrances',
      'exits',
      'peakDensity',
    ])
    const document = createAnalyticsDocument(report)
    const serialized = serializeExchangeDocument(document)
    expect(serialized).toContain('"kind": "analytics"')
    expect(serialized).toContain('"version": 1')
    expect(serialized).not.toMatch(/series|samples|history|timeline/i)

    report.zones[0]!.rect.x = 999
    report.zones[0]!.metrics.completedVisitDurationsS.push(123)
    const fresh = accumulator.buildReport(reportMeta())
    expect(fresh.zones[0]!.rect.x).toBe(0)
    expect(fresh.zones[0]!.metrics.completedVisitDurationsS).toEqual([])
  })

  it('детерминированно повторяет одинаковые наблюдения и отклоняет ретроспективную правку', () => {
    const build = () => {
      const accumulator = new ZoneAnalyticsAccumulator({
        zones: [makeZone()],
      })
      const agents = [
        { x: 10, y: 10 },
        { x: 1, y: 1, vx: 0.7 },
        { x: 1, y: 1, vx: 0.7 },
        { x: 10, y: 10 },
      ]
      agents.forEach((agent, step) => {
        accumulator.observeStep(makeObservation(step, 1, [agent]))
      })
      return accumulator.buildReport(reportMeta())
    }
    expect(build()).toEqual(build())

    const accumulator = new ZoneAnalyticsAccumulator()
    accumulator.observeStep(makeObservation(0, 1, [{ x: 1, y: 1 }]))
    expect(() =>
      accumulator.upsertZone(makeZone({ id: 'late' }), BASE_MS + 500),
    ).toThrowError(/раньше последнего/)
    expect(accumulator.getZoneSummary('late')).toBeUndefined()
  })
})

describe('подключение аналитики к одному воркеру без рендера', () => {
  it('собирает метрики через onStep и отдаёт корректный отчёт', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({
          id: 'start-zone',
          name: 'Старт',
          rect: { x: 0, y: 0, width: 2, height: 4 },
        }),
      ],
    })
    let hookSteps = 0
    const hooks = accumulator.createStepHook()
    const timer = new ManualTimer()
    const messages: Array<{ readonly kind: string }> = []
    const runtime = new SimulationWorkerRuntime({
      postMessage: (message) => {
        messages.push(message)
      },
      options: {
        timer,
        maxInFlightSnapshots: 100,
        snapshotIntervalMs: 0,
      },
      hooks: {
        onStep(observation) {
          hookSteps += 1
          hooks.onStep?.(observation)
        },
      },
    })

    runtime.handleMessage({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'launch',
      runId: 'run-1',
      requestId: 'launch-1',
      input: makeSmallLaunchInput({
        renderEnabled: false,
        settings: { stepFrequencyHz: 1 },
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    })
    timer.advance(0)
    expect(messages.some((message) => message.kind === 'prepared')).toBe(true)
    timer.advance(3_000)
    runtime.handleMessage({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'pause',
      runId: 'run-1',
      requestId: 'pause-1',
    })
    runtime.dispose()

    expect(hookSteps).toBe(3)
    const report = accumulator.buildReport(reportMeta())
    expect(() => AnalyticsSchema.parse(report)).not.toThrow()
    const summary = accumulator.getZoneSummary('start-zone')!
    expect(summary.observedDurationS).toBe(3)
    expect(summary.metrics.peakDensity).toBeGreaterThanOrEqual(0)
    expect(report.zones[0]!.metrics).toEqual(summary.metrics)
  })
})
