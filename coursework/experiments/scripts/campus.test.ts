import { expect, it } from 'vitest'
import { SimulationRun } from '@/engine/core/simulation-run'
import type { ResearchTrip } from '@/engine/research'
import { campusCases, cases } from './batch-plan'
import { campusLaunch, summarizeTrips } from './campus'

it('план без повторов и с изменением ровно одного фактора', () => {
  const keys = ['count', 'counter', 'staggerMinutes', 'throughput', 'followWeight', 'separationWeight'] as const
  expect(new Set(campusCases.map(c => keys.map(k => c[k]).join()))).toHaveLength(13)
  expect(new Set(cases.map(c => c.id))).toHaveLength(18)
  for (const c of campusCases.slice(1)) {
    expect(keys.filter(k => c[k] !== campusCases[0]![k])).toHaveLength(1)
  }
})

it('проверяет входные данные без подготовки полей и прогона серии', () => {
  for (const c of campusCases) {
    const run = new SimulationRun(campusLaunch(c))
    expect(run.agentDescriptors).toHaveLength(c.count + c.counter)
    expect(run.totalSteps).toBe(54000)
    expect(run.launch.map.points.find(p => p.id === 'room-515y')!.room.throughput).toBe(c.throughput)
  }
})

it('различает общий и личный срок, выход до звонка и пропуски', () => {
  const trip: ResearchTrip = {
    agentIndex: 0, occurrenceIndex: 1, pointId: 'room-515y',
    plannedMs: 601000, departedMs: 1000, arrivedMs: 601000,
    departureKind: 'exit', travelTimeS: 600, latenessS: 0, status: 'arrived',
  }
  const summary = summarizeTrips({
    trips: [
      trip,
      { ...trip, agentIndex: 1, plannedMs: 661000, arrivedMs: 661000, travelTimeS: 660 },
      { ...trip, agentIndex: 2, departedMs: 0, arrivedMs: 602000, travelTimeS: 602, latenessS: 1 },
      { ...trip, agentIndex: 3, arrivedMs: null, travelTimeS: null, latenessS: null, status: 'notArrived' },
      { ...trip, agentIndex: 4, pointId: 'counter-end' },
    ],
    rooms: ['room-524', 'room-515y'].map(pointId => ({ pointId, maxEntryQueue: 7, maxExitQueue: 3 })),
  }, 1000)
  expect(summary).toMatchObject({
    earlyExits524: 1, entered515By1010: 1, onTime: 2, arrived: 3, late: 1, missing: 1,
    maxEntry515: 7, maxExit524: 3, meanDelayLateS: 1, counterArrived: 1, completedTransfers: 3,
  })
})
