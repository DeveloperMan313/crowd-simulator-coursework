import { describe, expect, it } from 'vitest'
import { AnalyticsSchema } from '@/models/analytics'
import {
  createAnalyticsDocument,
  serializeExchangeDocument,
} from '@/models/documents'
import { parseLocalDateTime } from '@/models/time'
import {
  createSimulationLaunchSnapshot,
  SimulationRun,
  type SimulationStepObservation,
} from '@/engine/core'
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

function makeTimedObservation(
  timeStartMs: number,
  timeEndMs: number,
  agents: readonly SyntheticAgent[],
  roomEvents: SimulationStepObservation['roomEvents'] = [],
  exitPlacements: SimulationStepObservation['exitPlacements'] = [],
): SimulationStepObservation {
  return {
    completedSteps: 1,
    stepIndex: 0,
    dtSeconds: (timeEndMs - timeStartMs) / 1000,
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
    roomEvents,
    exitPlacements,
  }
}

function seedAgents(
  accumulator: ZoneAnalyticsAccumulator,
  modelTimeMs: number,
  agents: readonly SyntheticAgent[],
  zoneId?: string,
): void {
  accumulator.seedObservation(
    {
      modelTimeMs,
      x: agents.map((agent) => agent.x),
      y: agents.map((agent) => agent.y),
      vx: agents.map((agent) => agent.vx ?? 0),
      vy: agents.map((agent) => agent.vy ?? 0),
      active: agents.map((agent) => (agent.active === false ? 0 : 1)),
    },
    zoneId,
  )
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
    const outside = { x: 10, y: 10, vx: 2 }
    seedAgents(accumulator, BASE_MS, [inside, { ...inside, vx: 4 }])
    for (let step = 0; step < 10; step += 1) {
      // Состояние на конце шага: t=1..4 внутри, t=5..10 снаружи.
      const agent = step < 4 ? inside : outside
      accumulator.observeStep(
        makeObservation(step, 1, [agent, { ...agent, vx: 4 }]),
      )
    }

    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(10)
    expect(summary.metrics.averageDensity).toBeCloseTo(0.1, 12)
    expect(summary.metrics.peakDensity).toBeCloseTo(0.2, 12)
    expect(summary.metrics.averageSpeedMps).toBeCloseTo(3, 12)
    // Агенты уже внутри на seed-снимке — незавершённый левый визит.
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(2)
    expect(summary.metrics.completedVisits).toBe(0)

    const report = accumulator.buildReport(reportMeta())
    expect(report.zones[0]!.metrics.averageDensity).toBeCloseTo(0.1, 12)
    expect(report.zones[0]!.metrics.peakDensity).toBeCloseTo(0.2, 12)
  })

  it('вне→внутри→вне за 2 шага даёт 1/1/1 и 0,5 с', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    seedAgents(accumulator, BASE_MS, [{ x: 10, y: 10, vx: 2 }])
    accumulator.observeStep(
      makeObservation(0, 0.5, [{ x: 1, y: 1, vx: 2 }]),
    )
    accumulator.observeStep(
      makeObservation(1, 0.5, [{ x: 10, y: 10, vx: 2 }]),
    )
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.metrics.entrances).toBe(1)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(1)
    expect(summary.metrics.completedVisitDurationsS).toEqual([0.5])
    expect(summary.averageVisitDurationS).toBe(0.5)
    expect(summary.observedDurationS).toBe(1)
    expect(summary.metrics.averageDensity).toBeCloseTo(0.05, 12)
    expect(summary.metrics.peakDensity).toBeCloseTo(0.1, 12)
    expect(summary.metrics.averageSpeedMps).toBe(2)
  })

  it('на первом шаге интегрирует предыдущую занятость до конца шага и не выдумывает вход', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    seedAgents(accumulator, BASE_MS, [{ x: 1, y: 1, vx: 2 }])
    accumulator.observeStep(
      makeObservation(0, 0.5, [{ x: 10, y: 10, vx: 2 }]),
    )
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(0.5)
    expect(summary.metrics.averageDensity).toBeCloseTo(0.1, 12)
    expect(summary.metrics.averageSpeedMps).toBe(2)
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(0)
  })

  it('копирует seed-буферы и не хранит ссылки на изменяемые массивы', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    const x = [1]
    const y = [1]
    const vx = [2]
    const vy = [0]
    const active = [1]
    accumulator.seedObservation({
      modelTimeMs: BASE_MS,
      x,
      y,
      vx,
      vy,
      active,
    })
    x[0] = 10
    y[0] = 10
    vx[0] = 100
    vy[0] = 100
    active[0] = 0
    accumulator.observeStep(
      makeObservation(0, 0.5, [{ x: 1, y: 1, vx: 2 }]),
    )
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(0)
    expect(summary.metrics.averageSpeedMps).toBe(2)
    expect(summary.metrics.averageDensity).toBeCloseTo(0.1, 12)
  })

  it('считает повторные посещения, отдельные входы/выходы, длительности и среднее', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    const inside = { x: 1, y: 1, vx: 1.5 }
    const outside = { x: 10, y: 10, vx: 1.5 }
    seedAgents(accumulator, BASE_MS, [outside])
    // Состояния на концах шагов t=1..9.
    const path = [
      inside,
      inside,
      outside,
      outside,
      inside,
      inside,
      inside,
      outside,
      outside,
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
    seedAgents(accumulator, BASE_MS, [inside, outside])
    for (let step = 0; step < 9; step += 1) {
      const leftIncomplete = step < 2 ? inside : outside
      const rightIncomplete = step < 2 ? outside : inside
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
    const inside = { x: 1, y: 1, vx: 1 }
    seedAgents(accumulator, BASE_MS, [inside])
    // Шаг 7 с: 9 шагов покрывают 63 с, но окно заканчивается на 60 с.
    for (let step = 0; step < 9; step += 1) {
      accumulator.observeStep(makeObservation(step, 7, [inside]))
    }
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(60)
    expect(summary.metrics.averageDensity).toBeCloseTo(1 / 10, 12)
    expect(summary.metrics.peakDensity).toBeCloseTo(0.1, 12)
  })

  it('включает переход ровно на левой границе полуоткрытого окна', () => {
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
    seedAgents(accumulator, BASE_MS, [outside])
    const states = [outside, outside, inside, outside]
    states.forEach((agent, step) => {
      accumulator.observeStep(makeObservation(step, 20, [agent]))
    })
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(20)
    expect(summary.metrics.entrances).toBe(1)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(1)
    expect(summary.metrics.completedVisitDurationsS).toEqual([20])
    expect(summary.metrics.averageDensity).toBeCloseTo(1 / 10, 12)
  })

  it('исключает переход ровно на правой границе полуоткрытого окна', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({
          observationWindow: {
            from: '2026-05-01T09:00',
            to: '2026-05-01T09:01',
          },
        }),
      ],
    })
    const inside = { x: 1, y: 1 }
    const outside = { x: 10, y: 10 }
    seedAgents(accumulator, BASE_MS, [outside])
    const states = [inside, inside, outside]
    states.forEach((agent, step) => {
      accumulator.observeStep(makeObservation(step, 20, [agent]))
    })
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(60)
    expect(summary.metrics.entrances).toBe(1)
    expect(summary.metrics.exits).toBe(0)
    expect(summary.metrics.completedVisits).toBe(0)
    expect(summary.metrics.averageDensity).toBeCloseTo(40 / (10 * 60), 12)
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
    seedAgents(accumulator, BASE_MS, [outside])
    const states = [
      outside,
      outside,
      outside,
      outside,
      outside,
      outside,
      outside,
      inside, // конец шага t=56 с, до окна
      inside,
      inside,
      outside, // выход в t=77 с внутри окна
      outside,
    ]
    states.forEach((agent, step) => {
      accumulator.observeStep(makeObservation(step, 7, [agent]))
    })
    const summary = accumulator.getZoneSummary('zone-1')!
    // Пересечение окна [60,120) с шагами 8..11: [60,63)+[63,70)+[70,77)+[77,84).
    expect(summary.observedDurationS).toBe(24)
    // Внутри [60,77): 17 с.
    expect(summary.metrics.averageDensity).toBeCloseTo(17 / (10 * 24), 12)
    // Вход был до окна (в 56 с), выход в 77 с засчитан, но проход не завершён.
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(0)
  })

  it('не учитывает неактивных в помещении, закрывает и открывает визиты', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    const outside = { x: 10, y: 10 }
    const steps: SyntheticAgent[] = [
      outside, // t=1: вход в 2 с
      { x: 1, y: 1, vx: 2, active: true },
      { x: 1, y: 1, vx: 0, active: false }, // t=3: в помещении, выход в 3 с
      { x: 1, y: 1, vx: 0, active: false },
      { x: 1, y: 1, vx: 2, active: true }, // t=5: возврат, вход в 5 с
      { x: 1, y: 1, vx: 2, active: true },
      { x: 10, y: 10, active: true }, // t=7: выход в 7 с
    ]
    seedAgents(accumulator, BASE_MS, [outside, { x: 1, y: 1, vx: 100, active: false }])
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
    const agents = [
      { x: 0, y: 0 }, // левая/нижняя границы включены
      { x: 5, y: 5 }, // внутри
      { x: 10, y: 5 }, // правая граница исключена
      { x: 5, y: 10 }, // верхняя граница исключена
      { x: -0.2, y: 5 }, // центр снаружи, хотя диск радиуса 1 пересёк бы край
    ]
    seedAgents(accumulator, BASE_MS, agents)
    accumulator.observeStep(makeObservation(0, 1, agents))
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.metrics.peakDensity).toBeCloseTo(2 / 100, 12)
    expect(summary.metrics.averageDensity).toBeCloseTo(2 / 100, 12)
  })

  it('новая и изменённая зоны на паузе стартуют с seed без прошлых проходов, не сбрасывая другие', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({ id: 'a', name: 'A' }),
        makeZone({ id: 'b', name: 'B' }),
      ],
    })
    const inside = { x: 1, y: 1 }
    const outside = { x: 10, y: 10 }
    seedAgents(accumulator, BASE_MS, [outside])
    const before = [inside, inside, outside, outside, outside]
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
    // После создания/сброса на паузе агенту воркера передают актуальный снимок.
    seedAgents(accumulator, BASE_MS + 5_000, [outside], 'b')
    seedAgents(accumulator, BASE_MS + 5_000, [outside], 'c')
    expect(accumulator.getZoneSummary('a')!.metrics).toEqual(
      aBefore.metrics,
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

  it('новая зона на паузе с агентом внутри не создаёт ложный вход', () => {
    const accumulator = new ZoneAnalyticsAccumulator()
    const inside = { x: 1, y: 1 }
    const outside = { x: 10, y: 10 }
    seedAgents(accumulator, BASE_MS, [inside])
    accumulator.observeStep(makeObservation(0, 1, [inside]))
    accumulator.upsertZone(makeZone({ id: 'new-zone' }), BASE_MS + 1_000)
    seedAgents(accumulator, BASE_MS + 1_000, [inside], 'new-zone')
    accumulator.observeStep(makeObservation(1, 1, [inside]))
    accumulator.observeStep(makeObservation(2, 1, [outside]))
    const summary = accumulator.getZoneSummary('new-zone')!
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(0)
    expect(summary.observedDurationS).toBe(2)
    expect(summary.metrics.averageDensity).toBeCloseTo(0.1, 12)
  })

  it('сброс зоны на паузе с агентом внутри начинает наблюдение без ложного входа', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone({ id: 'a', name: 'A' })],
    })
    const inside = { x: 1, y: 1 }
    const outside = { x: 10, y: 10 }
    seedAgents(accumulator, BASE_MS, [outside])
    accumulator.observeStep(makeObservation(0, 1, [inside]))
    const aBefore = accumulator.getZoneSummary('a')!
    expect(aBefore.metrics.entrances).toBe(1)

    accumulator.upsertZone(
      makeZone({ id: 'a', name: 'A изменена' }),
      BASE_MS + 1_000,
    )
    seedAgents(accumulator, BASE_MS + 1_000, [inside], 'a')
    accumulator.observeStep(makeObservation(1, 1, [outside]))

    const summary = accumulator.getZoneSummary('a')!
    expect(summary.config.name).toBe('A изменена')
    expect(summary.metrics.entrances).toBe(0)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(0)
    expect(summary.observedDurationS).toBe(1)
  })

  it('завершает визит при входе в помещение в 59,5 с в первом окне без утечки во второе', () => {
    const firstWindow = makeZone({
      id: 'first-window',
      rect: { x: 0, y: 0, width: 10, height: 10 },
      observationWindow: {
        from: '2026-05-01T09:00',
        to: '2026-05-01T09:01',
      },
    })
    const nextWindow = makeZone({
      id: 'next-window',
      rect: { x: 0, y: 0, width: 10, height: 10 },
      observationWindow: {
        from: '2026-05-01T09:01',
        to: '2026-05-01T09:02',
      },
    })
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [firstWindow, nextWindow],
    })
    const inside = { x: 1, y: 1, vx: 2 }
    seedAgents(accumulator, BASE_MS, [{ x: 10, y: 10, vx: 2 }])
    accumulator.observeStep(
      makeTimedObservation(BASE_MS, BASE_MS + 1_000, [inside]),
    )
    accumulator.observeStep(
      makeTimedObservation(BASE_MS + 1_000, BASE_MS + 59_500, [inside]),
    )
    const doorTime = BASE_MS + 59_500
    accumulator.observeStep(
      makeTimedObservation(
        doorTime,
        BASE_MS + 60_000,
        [{ x: 1, y: 1, vx: 0, active: false }],
        [
          {
            kind: 'entry',
            pointId: 'room',
            agentIndex: 0,
            timeMs: doorTime,
          },
        ],
      ),
    )

    const first = accumulator.getZoneSummary('first-window')!
    expect(first.observedDurationS).toBe(60)
    expect(first.metrics.entrances).toBe(1)
    expect(first.metrics.exits).toBe(1)
    expect(first.metrics.completedVisits).toBe(1)
    expect(first.metrics.completedVisitDurationsS).toEqual([58.5])
    expect(first.metrics.averageDensity).toBeCloseTo(
      58.5 / (100 * 60),
      12,
    )
    expect(first.metrics.peakDensity).toBeCloseTo(1 / 100, 12)

    const nextBefore = accumulator.getZoneSummary('next-window')!
    expect(nextBefore.observedDurationS).toBe(0)
    expect(nextBefore.metrics.exits).toBe(0)
    expect(nextBefore.metrics.entrances).toBe(0)

    accumulator.observeStep(
      makeTimedObservation(
        BASE_MS + 60_000,
        BASE_MS + 60_500,
        [{ x: 1, y: 1, vx: 0, active: false }],
      ),
    )
    const nextAfter = accumulator.getZoneSummary('next-window')!
    expect(nextAfter.observedDurationS).toBe(0.5)
    expect(nextAfter.metrics.entrances).toBe(0)
    expect(nextAfter.metrics.exits).toBe(0)
    expect(nextAfter.metrics.completedVisits).toBe(0)
    expect(nextAfter.metrics.averageDensity).toBe(0)
  })

  it('симметричный выход из помещения активирует агента в позиции размещения с времени события', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({
          id: 'zone-1',
          rect: { x: 0, y: 0, width: 5, height: 2 },
          observationWindow: {
            from: '2026-05-01T09:00',
            to: '2026-05-01T09:01',
          },
        }),
      ],
    })
    const inactive = { x: 1, y: 1, vx: 0, active: false }
    const active = { x: 1, y: 1, vx: 2, active: true }
    seedAgents(accumulator, BASE_MS, [inactive])
    accumulator.observeStep(
      makeTimedObservation(BASE_MS, BASE_MS + 50_000, [inactive]),
    )
    const exitTime = BASE_MS + 50_250
    const placement = { agentIndex: 0, x: 1, y: 1 }
    accumulator.observeStep(
      makeTimedObservation(
        BASE_MS + 50_000,
        BASE_MS + 51_000,
        [active],
        [
          {
            kind: 'exit',
            pointId: 'room',
            agentIndex: 0,
            timeMs: exitTime,
            x: 1,
            y: 1,
          },
        ],
        [placement],
      ),
    )
    accumulator.observeStep(
      makeTimedObservation(
        BASE_MS + 51_000,
        BASE_MS + 52_000,
        [{ x: 10, y: 10, vx: 0, active: true }],
      ),
    )
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(52)
    expect(summary.metrics.entrances).toBe(1)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(1)
    expect(summary.metrics.completedVisitDurationsS).toEqual([1.75])
    expect(summary.metrics.averageDensity).toBeCloseTo(
      1.75 / (10 * 52),
      12,
    )
    expect(summary.metrics.peakDensity).toBeCloseTo(0.1, 12)
  })

  it('делит шаг по нескольким событиям помещений разных агентов и времён', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [
        makeZone({
          rect: { x: 0, y: 0, width: 5, height: 2 },
        }),
      ],
    })
    seedAgents(accumulator, BASE_MS, [
      { x: 1, y: 1, vx: 2, active: true },
      { x: 10, y: 10, vx: 0, active: false },
    ])
    const exitTime = BASE_MS + 100
    const entryTime = BASE_MS + 250
    accumulator.observeStep(
      makeTimedObservation(
        BASE_MS,
        BASE_MS + 1_000,
        [
          { x: 1, y: 1, vx: 0, active: false },
          { x: 1, y: 1, vx: 0, active: true },
        ],
        [
          {
            kind: 'exit',
            pointId: 'room',
            agentIndex: 1,
            timeMs: exitTime,
            x: 1,
            y: 1,
          },
          {
            kind: 'entry',
            pointId: 'room',
            agentIndex: 0,
            timeMs: entryTime,
          },
        ],
        [{ agentIndex: 1, x: 1, y: 1 }],
      ),
    )
    const summary = accumulator.getZoneSummary('zone-1')!
    expect(summary.observedDurationS).toBe(1)
    expect(summary.metrics.entrances).toBe(1)
    expect(summary.metrics.exits).toBe(1)
    expect(summary.metrics.completedVisits).toBe(0)
    expect(summary.metrics.averageDensity).toBeCloseTo(
      1.15 / 10,
      12,
    )
    expect(summary.metrics.peakDensity).toBeCloseTo(0.2, 12)
    expect(summary.metrics.averageSpeedMps).toBeCloseTo(0.5 / 1.15, 12)
  })

  it('после seed на паузе событие входа применяет активность с времени события', () => {
    const keep = makeZone({ id: 'keep', name: 'Keep' })
    const fresh = makeZone({ id: 'fresh', name: 'Fresh' })
    const inside = { x: 1, y: 1, vx: 2, active: true }
    const accumulator = new ZoneAnalyticsAccumulator({ zones: [keep] })
    seedAgents(accumulator, BASE_MS, [inside])
    accumulator.observeStep(
      makeTimedObservation(BASE_MS, BASE_MS + 1_000, [inside]),
    )
    accumulator.upsertZone(fresh, BASE_MS + 1_000)
    seedAgents(accumulator, BASE_MS + 1_000, [inside], 'fresh')
    accumulator.observeStep(
      makeTimedObservation(BASE_MS + 1_000, BASE_MS + 2_000, [inside]),
    )
    const eventTime = BASE_MS + 2_000
    accumulator.observeStep(
      makeTimedObservation(
        eventTime,
        BASE_MS + 3_000,
        [{ x: 1, y: 1, vx: 0, active: false }],
        [
          {
            kind: 'entry',
            pointId: 'room',
            agentIndex: 0,
            timeMs: eventTime,
          },
        ],
      ),
    )
    const freshSummary = accumulator.getZoneSummary('fresh')!
    expect(freshSummary.observedDurationS).toBe(2)
    expect(freshSummary.metrics.entrances).toBe(0)
    expect(freshSummary.metrics.exits).toBe(1)
    expect(freshSummary.metrics.completedVisits).toBe(0)
    expect(freshSummary.metrics.averageDensity).toBeCloseTo(
      1 / (10 * 2),
      12,
    )
    const keepSummary = accumulator.getZoneSummary('keep')!
    expect(keepSummary.metrics.entrances).toBe(0)
    expect(keepSummary.metrics.exits).toBe(1)
    expect(keepSummary.observedDurationS).toBe(3)
  })

  it('отдаёт отчёт схемы Analytics без временных рядов и без общих ссылок', () => {
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [makeZone()],
    })
    seedAgents(accumulator, BASE_MS, [{ x: 1, y: 1, vx: 2 }])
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

  it('детерминированно повторяет одинаковые наблюдения и отклоняет ретроспективные правки', () => {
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
      seedAgents(accumulator, BASE_MS, [agents[0]!])
      agents.slice(1).forEach((agent, step) => {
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
    expect(() =>
      accumulator.seedObservation({
        modelTimeMs: BASE_MS + 500,
        x: [1],
        y: [1],
        vx: [0],
        vy: [0],
        active: [1],
      }),
    ).toThrowError(/раньше последнего/)
    expect(() =>
      accumulator.seedObservation(
        {
          modelTimeMs: BASE_MS + 2_000,
          x: [1],
          y: [1],
          vx: [0],
          vy: [0],
          active: [1],
        },
        'missing-zone',
      ),
    ).toThrowError(/не найдена/)
  })
})

describe('реальный SimulationRun и события помещения', () => {
  it('использует время roomEvents вместо конца шага на реальном входе в помещение', () => {
    const input = makeSmallLaunchInput({
      renderEnabled: false,
      period: {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:01',
      },
      records: [
        {
          id: 'r-a',
          groupId: 'group-1',
          destinationPointId: 'room-a',
          interval: { start: '09:00', end: '09:01' },
          rule: { kind: 'date', date: '2026-05-01' },
        },
      ],
      settings: { seed: 77, stepFrequencyHz: 2 },
      members: [
        {
          id: 'agent-1',
          fullName: 'Агент',
          radiusM: 0.25,
          maxSpeedMps: 1,
          accelerationMps2: 10,
        },
      ],
    })
    const zones: ZoneAnalyticsConfig[] = [
      makeZone({
        id: 'door-broad',
        rect: { x: 0, y: 0, width: 12, height: 8 },
      }),
      makeZone({
        id: 'door-visit',
        rect: { x: 2.25, y: 0, width: 9.75, height: 8 },
      }),
    ]
    const accumulator = new ZoneAnalyticsAccumulator({ zones })
    const launched = createSimulationLaunchSnapshot(input)
    expect(launched.ok).toBe(true)
    if (!launched.ok) return
    const run = new SimulationRun(launched.snapshot, {
      hooks: accumulator.createStepHook(),
    })
    for (const _ of run.prepare()) {
      // Подготовка навигации, расписания и физики.
    }
    const initial = run.captureStateSnapshot()
    accumulator.seedObservation({
      modelTimeMs: initial.modelTimeMs,
      x: initial.state.x,
      y: initial.state.y,
      vx: initial.state.vx,
      vy: initial.state.vy,
      active: initial.state.active,
    })

    let entryTimeS: number | null = null
    let observedEntryStepEndS: number | null = null
    for (let index = 1; index <= 8; index += 1) {
      const observation = run.step()
      const entry = observation.roomEvents.find(
        (event) => event.kind === 'entry' && event.pointId === 'room-a',
      )
      if (entry) {
        entryTimeS = (entry.timeMs - initial.modelTimeMs) / 1000
        observedEntryStepEndS = (observation.timeEndMs - initial.modelTimeMs) / 1000
      }
    }
    expect(entryTimeS).toBe(3)
    expect(observedEntryStepEndS).toBe(3.5)

    const broad = accumulator.getZoneSummary('door-broad')!
    expect(broad.observedDurationS).toBe(4)
    expect(broad.metrics.entrances).toBe(0)
    expect(broad.metrics.exits).toBe(1)
    expect(broad.metrics.averageDensity).toBeCloseTo(3 / (96 * 4), 12)

    const visit = accumulator.getZoneSummary('door-visit')!
    expect(visit.metrics.entrances).toBe(1)
    expect(visit.metrics.exits).toBe(1)
    expect(visit.metrics.completedVisits).toBe(1)
    expect(visit.metrics.completedVisitDurationsS).toEqual([1.5])
  })
})

describe('подключение аналитики к одному воркеру', () => {
  it('ловит переходы первого шага по реальному начальному снимку и собирает отчёт', () => {
    const startZone = makeZone({
      id: 'start-zone',
      name: 'Старт',
      rect: { x: 0.5, y: 1.5, width: 1, height: 1 },
    })
    const destinationZone = makeZone({
      id: 'destination-zone',
      name: 'Переход',
      rect: { x: 1.75, y: 1.5, width: 0.5, height: 1 },
    })
    const accumulator = new ZoneAnalyticsAccumulator({
      zones: [startZone, destinationZone],
    })
    const timer = new ManualTimer()
    const messages: Array<{
      readonly kind: string
      readonly step?: number
      readonly modelTimeMs?: number
      readonly x?: Float64Array
      readonly y?: Float64Array
      readonly vx?: Float64Array
      readonly vy?: Float64Array
      readonly active?: Uint8Array
    }> = []
    const runtime = new SimulationWorkerRuntime({
      postMessage: (message) => {
        messages.push(message)
      },
      options: {
        timer,
        maxInFlightSnapshots: 100,
        snapshotIntervalMs: 0,
      },
      hooks: accumulator.createStepHook(),
    })

    runtime.handleMessage({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'launch',
      runId: 'run-1',
      requestId: 'launch-1',
      input: makeSmallLaunchInput({
        renderEnabled: true,
        members: [
          {
            id: 'agent-1',
            fullName: 'Иванов Иван Иванович',
            radiusM: 0.25,
            maxSpeedMps: 2,
            accelerationMps2: 10,
          },
        ],
        settings: { seed: 77, stepFrequencyHz: 2 },
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    })
    timer.advance(0)
    expect(messages.some((message) => message.kind === 'prepared')).toBe(true)
    const initial = messages.find(
      (message) => message.kind === 'snapshot' && message.step === 0,
    )
    expect(initial).toBeDefined()
    accumulator.seedObservation({
      modelTimeMs: initial!.modelTimeMs!,
      x: initial!.x!,
      y: initial!.y!,
      vx: initial!.vx!,
      vy: initial!.vy!,
      active: initial!.active!,
    })
    timer.advance(500)
    timer.advance(500)
    runtime.handleMessage({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'pause',
      runId: 'run-1',
      requestId: 'pause-1',
    })
    runtime.dispose()

    const startSummary = accumulator.getZoneSummary('start-zone')!
    expect(startSummary.metrics.entrances).toBe(0)
    expect(startSummary.metrics.exits).toBe(1)
    expect(startSummary.metrics.completedVisits).toBe(0)

    const destination = accumulator.getZoneSummary('destination-zone')!
    expect(destination.metrics.entrances).toBe(1)
    expect(destination.metrics.exits).toBe(1)
    expect(destination.metrics.completedVisits).toBe(1)
    expect(destination.metrics.completedVisitDurationsS).toEqual([0.5])
    expect(destination.averageVisitDurationS).toBe(0.5)
    expect(destination.observedDurationS).toBe(1)

    const report = accumulator.buildReport(reportMeta())
    expect(() => AnalyticsSchema.parse(report)).not.toThrow()
    expect(report.zones).toHaveLength(2)
  })
})
