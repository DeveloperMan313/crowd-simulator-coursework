import { describe, expect, it } from 'vitest'
import type { SelectedAgentDetails } from '@/engine/core'
import type { ScheduleRecord } from '@/models/schedule'
import { parseLocalDateTime } from '@/models/time'

function at(base: string, seconds: number): number {
  return parseLocalDateTime(base) + seconds * 1000
}
import { makeRecord, makeSchedule } from '@/test/fixtures'
import {
  getGroupOccurrences,
  getGroupOccurrencesForPeriod,
  observeSelectedTarget,
  resolveActiveRecord,
  type RecordHistoryEntry,
} from './active-record'
import { normalizeSimulationSnapshot, type SimulationFrame } from './snapshot'

function makeFrame(
  overrides: {
    modelTimeMs?: number
    periodStart?: string
    periodEnd?: string
    runId?: string | null
  } = {},
): SimulationFrame {
  const periodStartMs = parseLocalDateTime(
    overrides.periodStart ?? '2026-05-01T08:59',
  )
  const periodEndMs = parseLocalDateTime(
    overrides.periodEnd ?? '2026-05-01T09:03',
  )
  const frame = normalizeSimulationSnapshot({
    protocolVersion: 1,
    kind: 'snapshot',
    runId: overrides.runId ?? 'run-1',
    sequence: 1,
    status: 'paused',
    step: 1,
    modelTimeMs:
      overrides.modelTimeMs ?? at('2026-05-01T09:00', 30),
    elapsedSeconds: 1,
    periodStartMs,
    periodEndMs,
    seed: 1,
    speed: 1,
    count: 1,
    x: new Float64Array([1]),
    y: new Float64Array([1]),
    vx: new Float64Array([0]),
    vy: new Float64Array([0]),
    active: new Uint8Array([0]),
    goalPointIds: [null],
    points: [],
    unreachableCount: 0,
    unreachableAgentIds: [],
    unreachableGoalCount: 0,
    selectedAgent: null,
    renderEnabled: true,
  }).frame!
  return frame
}

function makeAgent(
  overrides: Partial<SelectedAgentDetails> = {},
): SelectedAgentDetails {
  return {
    agentId: 'agent-1',
    agentIndex: 0,
    groupId: 'group-1',
    fullName: 'Первый',
    radiusM: 0.25,
    maxSpeedMps: 3,
    accelerationMps2: 4,
    phase: 'inside',
    status: 'inside',
    position: { x: 6.4, y: 4.7 },
    velocity: { x: 0, y: 0 },
    speedMps: 0,
    goalPointId: null,
    targetRecordId: null,
    targetOccurrenceIndex: null,
    insidePointId: 'point-room',
    exitRequested: false,
    anchorPointId: 'point-room',
    route: null,
    ...overrides,
  }
}

function makeTwoRecords(records?: ScheduleRecord[]) {
  return makeSchedule({
    experiment: {
      start: '2026-05-01T08:59',
      end: '2026-05-01T09:03',
    },
    records: records ?? [
      makeRecord({
        id: 'r-a',
        destinationPointId: 'point-room',
        interval: { start: '09:00', end: '09:01' },
        rule: { kind: 'date', date: '2026-05-01' },
      }),
      makeRecord({
        id: 'r-b',
        destinationPointId: 'point-room',
        interval: { start: '09:01', end: '09:02' },
        rule: { kind: 'date', date: '2026-05-01' },
      }),
    ],
  })
}

describe('действующая запись выбранного агента', () => {
  it('сохраняет запись на входе в помещение и меняет её после выхода к следующей цели', () => {
    const schedule = makeTwoRecords([
      makeRecord({
        id: 'r-a',
        destinationPointId: 'point-room',
        interval: { start: '09:00', end: '09:01' },
        rule: { kind: 'date', date: '2026-05-01' },
      }),
      makeRecord({
        id: 'r-b',
        destinationPointId: 'point-start',
        interval: { start: '09:01', end: '09:02' },
        rule: { kind: 'date', date: '2026-05-01' },
      }),
    ])
    const frame = makeFrame({ modelTimeMs: at('2026-05-01T09:00', 10) })
    const occurrences = getGroupOccurrences(schedule, frame, 'group-1')
    const history = new Map<string, RecordHistoryEntry>()

    const onMap = makeAgent({
      phase: 'on-map',
      status: 'moving',
      insidePointId: null,
      goalPointId: 'point-room',
      targetRecordId: 'r-a',
      targetOccurrenceIndex: 0,
    })
    observeSelectedTarget(history, schedule, frame, onMap)
    expect(history.get('agent-1')?.recordId).toBe('r-a')

    const inside = makeAgent()
    const resolvedInside = resolveActiveRecord({
      schedule,
      frame: makeFrame({
        modelTimeMs: at('2026-05-01T09:00', 25),
      }),
      agent: inside,
      occurrences,
      history,
    })
    expect(resolvedInside.recordId).toBe('r-a')
    expect(resolvedInside.record?.interval).toEqual({
      start: '09:00',
      end: '09:01',
    })
    expect(resolvedInside.occurrenceIndex).toBe(0)

    const exitFrame = makeFrame({
      modelTimeMs: at('2026-05-01T09:01', 5),
    })
    const exited = makeAgent({
      phase: 'on-map',
      status: 'moving',
      insidePointId: null,
      goalPointId: 'point-start',
      targetRecordId: 'r-b',
      targetOccurrenceIndex: 1,
    })
    observeSelectedTarget(history, schedule, exitFrame, exited)
    const resolvedExit = resolveActiveRecord({
      schedule,
      frame: exitFrame,
      agent: exited,
      occurrences: getGroupOccurrences(schedule, exitFrame, 'group-1'),
      history,
    })
    expect(resolvedExit.recordId).toBe('r-b')
    expect(resolvedExit.record?.interval).toEqual({
      start: '09:01',
      end: '09:02',
    })
  })

  it('без истории UI находит единственную запись помещения, в том числе при раннем прибытии', () => {
    const schedule = makeSchedule({
      experiment: {
        start: '2026-05-01T08:50',
        end: '2026-05-01T09:10',
      },
      records: [
        makeRecord({
          id: 'r-a',
          destinationPointId: 'point-room',
          interval: { start: '09:00', end: '09:01' },
          rule: { kind: 'date', date: '2026-05-01' },
        }),
        makeRecord({
          id: 'r-b',
          destinationPointId: 'point-start',
          interval: { start: '09:05', end: '09:06' },
          rule: { kind: 'date', date: '2026-05-01' },
        }),
      ],
    })
    const earlyFrame = makeFrame({
      periodStart: '2026-05-01T08:50',
      periodEnd: '2026-05-01T09:10',
      modelTimeMs: at('2026-05-01T08:59', 30),
    })
    const occurrences = getGroupOccurrences(schedule, earlyFrame, 'group-1')
    const resolved = resolveActiveRecord({
      schedule,
      frame: earlyFrame,
      agent: makeAgent(),
      occurrences,
      history: new Map(),
    })
    expect(resolved.recordId).toBe('r-a')
    expect(resolved.record?.interval.start).toBe('09:00')
  })

  it('корректно разворачивает ночную запись через полночь без локального времени', () => {
    const schedule = makeSchedule({
      experiment: {
        start: '2026-05-01T23:00',
        end: '2026-05-02T02:00',
      },
      records: [
        makeRecord({
          id: 'r-night',
          destinationPointId: 'point-room',
          interval: { start: '23:30', end: '01:00' },
          rule: { kind: 'date', date: '2026-05-01' },
        }),
        makeRecord({
          id: 'r-morning',
          destinationPointId: 'point-start',
          interval: { start: '01:30', end: '02:00' },
          rule: { kind: 'date', date: '2026-05-02' },
        }),
      ],
    })
    const frame = makeFrame({
      periodStart: '2026-05-01T23:00',
      periodEnd: '2026-05-02T02:00',
      modelTimeMs: parseLocalDateTime('2026-05-02T00:30'),
    })
    const occurrences = getGroupOccurrences(schedule, frame, 'group-1')
    expect(occurrences).toHaveLength(2)
    expect(occurrences[0]).toMatchObject({
      recordId: 'r-night',
      ruleDate: '2026-05-01',
    })
    const resolved = resolveActiveRecord({
      schedule,
      frame,
      agent: makeAgent(),
      occurrences,
      history: new Map(),
    })
    expect(resolved.recordId).toBe('r-night')
    expect(resolved.record?.interval).toEqual({
      start: '23:30',
      end: '01:00',
    })
  })

  it('не подменяет запись при неоднозначности и принимает явные поля контракта ядра', () => {
    const schedule = makeTwoRecords()
    const frame = makeFrame()
    const occurrences = getGroupOccurrences(schedule, frame, 'group-1')
    const history = new Map<string, RecordHistoryEntry>()

    const ambiguous = resolveActiveRecord({
      schedule,
      frame,
      agent: makeAgent(),
      occurrences,
      history,
    })
    expect(ambiguous.recordId).toBeNull()

    const withCoreFields = {
      ...makeAgent(),
      insideRecordId: 'r-b',
      insideOccurrenceIndex: 1,
    } as SelectedAgentDetails
    const resolved = resolveActiveRecord({
      schedule,
      frame,
      agent: withCoreFields,
      occurrences,
      history,
    })
    expect(resolved.recordId).toBe('r-b')
    expect(resolved.occurrenceIndex).toBe(1)
    expect(resolved.record?.interval.start).toBe('09:01')
  })

  it('отбрасывает историю при смене запуска, периода или обратном ходе времени', () => {
    const schedule = makeTwoRecords()
    const frame = makeFrame()
    const occurrences = getGroupOccurrences(schedule, frame, 'group-1')
    const history = new Map<string, RecordHistoryEntry>()
    observeSelectedTarget(history, schedule, makeFrame({ modelTimeMs: at('2026-05-01T09:00', 20) }), makeAgent({
      phase: 'on-map',
      status: 'moving',
      insidePointId: null,
      goalPointId: 'point-room',
      targetRecordId: 'r-a',
      targetOccurrenceIndex: 0,
    }))

    const otherRun = resolveActiveRecord({
      schedule,
      frame: makeFrame({ runId: 'run-2' }),
      agent: makeAgent(),
      occurrences,
      history,
    })
    expect(otherRun.recordId).toBeNull()

    const backward = resolveActiveRecord({
      schedule,
      frame: makeFrame({
        modelTimeMs: at('2026-05-01T09:00', 10),
      }),
      agent: makeAgent(),
      occurrences,
      history,
    })
    expect(backward.recordId).toBeNull()
  })

  it('повторяет развёртку и по периоду без готового кадра', () => {
    const schedule = makeTwoRecords()
    const occurrences = getGroupOccurrencesForPeriod(
      schedule,
      parseLocalDateTime('2026-05-01T08:59'),
      parseLocalDateTime('2026-05-01T09:03'),
      'group-1',
    )
    expect(occurrences.map((occurrence) => occurrence.recordId)).toEqual([
      'r-a',
      'r-b',
    ])
    expect(getGroupOccurrencesForPeriod(schedule, undefined, undefined, 'group-1')).toEqual([])
  })
})
