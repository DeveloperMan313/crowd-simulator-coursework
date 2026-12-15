import { expect, it } from 'vitest'
import { SimulationRun } from '@/engine/core/simulation-run'
import type { ResearchTrip } from '@/engine/research'
import { campusCases, cases } from './batch-plan'
import { campusLaunch, sectionMeter, summarizeTrips } from './campus'

it('считает оба направления только в сечении и не соединяет разрывы траектории', () => {
  const meter = sectionMeter(1)
  const coord = (value: number) => Float64Array.of(value)
  for (const [stepIndex, x] of [81, 79, 80, 81, 79, 79, 81, 79].entries()) {
    meter.observe({
      stepIndex, dtSeconds: 1, activeMask: Uint8Array.of(Number(stepIndex !== 4)),
      state: { x: coord(x), y: coord(stepIndex >= 6 ? 24 : 15), vx: coord(0), vy: coord(0) },
    })
  }
  expect(meter.crossings).toEqual([
    { agentIndex: 0, direction: 'west', elapsedS: 1.5 },
    { agentIndex: 0, direction: 'east', elapsedS: 3 },
  ])
})

it('план без повторов и с изменением ровно одного фактора', () => {
  const keys = ['count', 'counter', 'staggerMinutes', 'throughput', 'followWeight', 'separationWeight', 'pathTimeMargin', 'neighborAngleDeg'] as const
  expect(new Set(campusCases.map(c => keys.map(k => c[k]).join()))).toHaveLength(15)
  expect(new Set(cases.map(c => c.id))).toHaveLength(20)
  for (const c of campusCases.slice(1)) {
    expect(keys.filter(k => c[k] !== campusCases[0]![k])).toHaveLength(1)
  }
})

it('angle0 сохраняет тягу к цели и исключает даже параллельных соседей с учётом поправки PhysicsWorld', () => {
  const c = campusCases.find(c => c.id === 'angle0')!
  expect(cases.some(s => s.id === 'follow0')).toBe(false)
  expect(() => campusLaunch({ ...c, neighborAngleDeg: 0 })).toThrow()
  const launch = campusLaunch(c)
  const base = campusLaunch(campusCases[0]!)
  expect(launch).toEqual({ ...base, appliedSettings: { ...base.appliedSettings, neighborAngleDeg: 1e-14 } })
  expect(launch.appliedSettings.followWeight).toBe(1)
  expect(launch.appliedSettings.neighborAngleDeg * Math.PI / 180).toBeLessThan(8 * Number.EPSILON)
})

it('глобальный запас пути меняется только в k2 и k3, состав обоих потоков и расписание сохранены', () => {
  const base = campusLaunch(campusCases[0]!)
  for (const [id, pathTimeMargin] of [['k2', 2], ['k3', 3]] as const) {
    const launch = campusLaunch(campusCases.find(c => c.id === id)!)
    expect(launch).toEqual({ ...base, appliedSettings: { ...base.appliedSettings, pathTimeMargin } })
  }
  for (const c of campusCases.filter(c => !['k2', 'k3'].includes(c.id))) {
    expect(c.pathTimeMargin).toBe(1.2)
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
