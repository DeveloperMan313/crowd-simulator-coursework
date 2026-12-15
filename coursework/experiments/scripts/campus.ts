import { createSimulationLaunchSnapshot } from '@/engine/core/launch'
import { SimulationRun } from '@/engine/core/simulation-run'
import type { SimulationStepObservation } from '@/engine/core/types'
import type { ResearchReport } from '@/engine/research'
import { parseExchangeDocument } from '@/models/documents'
import documentText from '../maps/guk.json?raw'
import rect from '../maps/guk-zone.json'
import { makeCohort } from './cohort'
import { hz, type CampusCase } from './batch-plan'

const observationWindow = { from: '2026-12-16T10:00', to: '2026-12-16T10:10' }
const source = 'room-524'
const target = 'room-515y'

export function campusLaunch(params: CampusCase) {
  const parsed = parseExchangeDocument(documentText)
  if (!parsed.ok || parsed.document.kind !== 'map') throw new Error('Неверный документ ГУК')
  const map = parsed.document.data
  map.points.find(p => p.id === source)!.room.throughput = 2
  map.points.find(p => p.id === target)!.room.throughput = params.throughput
  const { followWeight, separationWeight, pathTimeMargin, neighborAngleDeg } = params
  const launch = createSimulationLaunchSnapshot({
    map, ...makeCohort(params),
    settings: { stepFrequencyHz: hz, followWeight, separationWeight, pathTimeMargin, neighborAngleDeg },
    zones: [{ id: 'corridor', name: 'Коридор', rect, observationWindow }],
    renderEnabled: false, recordingIntervalSeconds: 1800,
  })
  if (!launch.ok) throw new Error(JSON.stringify(launch.validation))
  return launch.snapshot
}

function stats(values: number[]) {
  return values.length ? {
    mean: values.reduce((a, b) => a + b, 0) / values.length,
    max: Math.max(...values),
  } : { mean: null, max: null }
}

export function summarizeTrips({ trips, rooms }: Pick<ResearchReport, 'trips' | 'rooms'>, breakMs: number) {
  const main = trips.filter(t => t.pointId === target)
  const arrived = main.filter(t => t.arrivedMs !== null)
  const counter = trips.filter(t => t.pointId === 'counter-end')
  const exits = main.filter(t => t.departureKind === 'exit')
  const travel = stats(exits.flatMap(t => t.travelTimeS === null ? [] : [t.travelTimeS]))
  const late = arrived.filter(t => t.arrivedMs! > t.plannedMs)
  const delay = stats(late.map(t => t.latenessS!))
  const initial = trips.filter(t => t.pointId === source)
  const times = initial.flatMap(t => t.arrivedMs === null ? [] : [t.arrivedMs])
  return {
    entered524By10: times.filter(t => t <= breakMs).length,
    firstEntry524Ms: times.length ? Math.min(...times) : null,
    lastEntry524Ms: times.length ? Math.max(...times) : null,
    missing524: initial.length - times.length,
    exited524: exits.length,
    earlyExits524: exits.filter(t => t.departedMs! < breakMs).length,
    entered515By1010: arrived.filter(t => t.arrivedMs! <= breakMs + 600000).length,
    onTime: arrived.length - late.length, arrived: arrived.length,
    missing: main.length - arrived.length, late: late.length,
    meanDelayLateS: delay.mean, maxDelayS: delay.max,
    completedTransfers: exits.filter(t => t.travelTimeS !== null).length,
    meanTravelS: travel.mean, maxTravelS: travel.max,
    maxEntry515: rooms.find(r => r.pointId === target)!.maxEntryQueue,
    maxExit524: rooms.find(r => r.pointId === source)!.maxExitQueue,
    counterArrived: counter.filter(t => t.arrivedMs !== null).length,
    counterMissing: counter.filter(t => t.arrivedMs === null).length,
  }
}

export function sectionMeter(count: number) {
  const sectionX = rect.x + rect.width / 2
  const px = new Float64Array(count).fill(NaN)
  const py = new Float64Array(count)
  const crossings: { agentIndex: number; elapsedS: number; direction: 'west' | 'east' }[] = []
  function observe(step: Pick<SimulationStepObservation, 'state' | 'activeMask' | 'stepIndex' | 'dtSeconds'>) {
    for (let i = 0; i < count; i++) {
      if (!step.activeMask[i]) {
        px[i] = NaN
        continue
      }
      const x = step.state.x[i]!, y = step.state.y[i]!, prev = px[i]!
      if ((prev < sectionX && x >= sectionX) || (prev >= sectionX && x < sectionX)) {
        const t = (sectionX - prev) / (x - prev)
        const atY = py[i]! + t * (y - py[i]!)
        if (atY >= rect.y && atY <= rect.y + rect.height) {
          crossings.push({
            agentIndex: i, elapsedS: (step.stepIndex + t) * step.dtSeconds,
            direction: x < prev ? 'west' : 'east',
          })
        }
      }
      px[i] = x
      py[i] = y
    }
  }
  return { observe, crossings }
}

function sample(run: SimulationRun, { state, activeMask }: SimulationStepObservation) {
  let inZone = 0, active = 0, speed = 0
  for (let i = 0; i < activeMask.length; i++) {
    if (!activeMask[i]) continue
    active++
    const x = state.x[i]!, y = state.y[i]!
    if (x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height) {
      inZone++
      speed += Math.hypot(state.vx[i]!, state.vy[i]!)
    }
  }
  const { points } = run.captureStateSnapshot()
  return {
    elapsedS: Math.round(run.elapsedSeconds), active, inZone,
    density: inZone / (rect.width * rect.height), speedMps: inZone ? speed / inZone : null,
    rooms: Object.fromEntries(points.map(p => [p.pointId, {
      occupancy: p.occupancy, entry: p.entryQueueLength, exit: p.exitQueueLength,
    }])),
  }
}

export function runCampus(params: CampusCase, progress: (text: string) => void) {
  const series: ReturnType<typeof sample>[] = []
  const meter = sectionMeter(params.count + params.counter)
  let done = false
  const run = new SimulationRun(campusLaunch(params), { hooks: {
    onStep(step) {
      meter.observe(step)
      if (step.completedSteps % hz) return
      const row = sample(run, step)
      series.push(row)
      const entered = row.rooms[target]!.occupancy
      const reverse = row.rooms['counter-end']!.occupancy
      done = row.elapsedS >= 900 && entered === params.count && reverse === params.counter
      if (row.elapsedS % 5 === 0) {
        const clock = new Date(step.modelTimeMs).toISOString().slice(11, 19)
        progress(`${clock} · на карте ${row.active} · 524: ${row.rooms[source]!.occupancy} · 515ю: ${entered} · встречных дошло ${reverse} · пересечений ${meter.crossings.length}`)
      }
    },
  } })
  let phase = ''
  for (const p of run.prepare()) {
    if (phase !== p.phase) {
      phase = p.phase
      progress(`Подготовка: ${phase}`)
    }
  }
  while (!done && !run.isCompleted) run.step()
  const report = run.getResearchReport()
  const zone = run.getAnalyticsSummary('corridor')!
  const { averageDensity, peakDensity, averageSpeedMps } = zone.metrics
  const west = meter.crossings.filter(c => c.direction === 'west').length
  return {
    summary: {
      ...summarizeTrips(report, run.periodStartMs + 300000),
      west, east: meter.crossings.length - west,
      averageDensity, peakDensity, averageSpeedMps,
    },
    settings: run.appliedSettings, period: run.launch.period, steps: run.completedSteps,
    agents: run.agentDescriptors, zone, series, report, crossings: meter.crossings,
  }
}
