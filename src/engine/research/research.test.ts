import { describe, expect, it } from 'vitest'
import { SimulationRun, createSimulationLaunchSnapshot } from '@/engine/core'
import {
  makeSmallGroup,
  makeSmallLaunchInput,
  makeSmallSchedule,
  makeUnreachableLaunchInput,
} from '@/engine/core/test-scene'

function prepare(input = makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } })) {
  const launch = createSimulationLaunchSnapshot(input)
  if (!launch.ok) throw new Error(JSON.stringify(launch.validation))
  const run = new SimulationRun(launch.snapshot)
  Array.from(run.prepare())
  return run
}

describe('Статистика переходов SimulationRun', () => {
  it('сопоставляет время именно с событиями дверей, отделяет будущие назначения', () => {
    const run = prepare()
    const initial = run.getResearchReport()
    expect(initial.summary).toMatchObject({
      pendingCount: 1, notArrivedCount: 1, lateShare: null, meanTravelTimeS: null,
    })
    const times: number[] = []
    while (!run.isCompleted) {
      for (const event of run.step().roomEvents) times.push(event.timeMs)
    }
    expect(times).toHaveLength(3)
    const report = run.getResearchReport()
    expect(report.trips[0]).toMatchObject({
      pointId: 'room-a', plannedMs: run.periodStartMs, departureKind: 'initial',
      departedMs: run.periodStartMs, arrivedMs: times[0],
      latenessS: (times[0]! - run.periodStartMs) / 1000,
    })
    expect(report.trips[1]).toMatchObject({
      pointId: 'room-b', plannedMs: run.periodStartMs + 60_000, departureKind: 'exit',
      departedMs: times[1], arrivedMs: times[2], travelTimeS: (times[2]! - times[1]!) / 1000,
    })
    expect(JSON.stringify(report)).not.toContain('Иванов')
    run.reset()
    expect(run.getResearchReport()).toEqual(initial)
    expect(report.summary.arrivedCount).toBe(2)
  })

  it('фиксирует отложенное первое назначение и вход на одном шаге', () => {
    const run = prepare(makeSmallLaunchInput({
      startPointId: 'room-b',
      records: makeSmallSchedule().records.slice(1),
      settings: { stepFrequencyHz: 10 },
    }))
    expect(run.getResearchReport().trips[0]?.departedMs).toBeNull()
    while (!run.isCompleted) run.step()
    const plannedMs = run.periodStartMs + 60_000
    expect(run.getResearchReport().trips[0]).toMatchObject({
      plannedMs, departedMs: plannedMs, arrivedMs: plannedMs, travelTimeS: 0,
    })
  })

  it('не подменяет отсутствие входа нулевым опозданием', () => {
    const run = prepare(makeUnreachableLaunchInput())
    while (!run.isCompleted) run.step()
    const report = run.getResearchReport()
    expect(report.trips[0]).toMatchObject({
      status: 'notArrived', arrivedMs: null, travelTimeS: null, latenessS: null,
    })
    expect(report.summary).toMatchObject({
      arrivedCount: 0, notArrivedCount: 1, lateCount: 0, meanLatenessS: null,
    })
  })

  it('различает повторные визиты, учитывает нули и пики очередей между снимками', () => {
    const member = makeSmallGroup().members[0]!
    const run = prepare(makeSmallLaunchInput({
      bindings: [{ groupId: 'group-1', startPointId: 'start', count: 3 }],
      members: [0, 1, 2].map(i => ({ ...member, id: `agent-${i}` })),
      records: makeSmallSchedule().records.map(r => ({ ...r, destinationPointId: 'start' })),
      settings: { stepFrequencyHz: 10 },
    }))
    const delays: number[] = []
    while (run.elapsedSeconds < 2) {
      for (const event of run.step().roomEvents) {
        delays.push((event.timeMs - run.periodStartMs) / 1000)
      }
    }
    const report = run.getResearchReport()
    expect(report.trips[0]).toMatchObject({ travelTimeS: 0, latenessS: 0 })
    expect(report.trips[1]).toMatchObject({ status: 'pending', arrivedMs: null })
    expect(report.summary).toMatchObject({
      arrivedCount: 3, lateCount: 2, lateShare: 2 / 3,
      maxLatenessS: Math.max(...delays), maxTravelTimeS: Math.max(...delays),
    })
    const mean = delays.reduce((a, b) => a + b, 0) / 3
    expect(report.summary.meanLatenessS).toBeCloseTo(mean)
    expect(report.summary.meanTravelTimeS).toBeCloseTo(mean)
    while (!run.isCompleted) run.step()
    expect(run.getResearchReport().rooms[0]).toMatchObject({
      pointId: 'start', maxEntryQueue: 2, maxExitQueue: 2,
    })
    run.reset()
    expect(run.getResearchReport().rooms[0]).toMatchObject({ maxEntryQueue: 0, maxExitQueue: 0 })
  })
})
