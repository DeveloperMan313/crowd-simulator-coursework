import {
  createSimulationLaunchSnapshot,
  SimulationRun,
  type SimulationLaunchInput,
  type SimulationStepObservation,
} from '@/engine/core'
import { createScheduleAgents } from '@/engine/schedules'
import { axisX, bottleneckMap, goal, sections } from './bottleneck-map.ts'

const pedestrian = { radiusM: 0.22, maxSpeedMps: 1.4, accelerationMps2: 2 }

export function makeBottleneck(width: number): SimulationLaunchInput {
  const map = bottleneckMap(width)
  const starts = map.points.filter(point => point.id !== goal.id)
  const groups = starts.map((point, i) => ({
    id: `group-${i + 1}`,
    name: point.name,
    members: [{ id: `p${i + 1}`, fullName: `Пешеход ${i + 1}`, ...pedestrian }],
  }))
  return {
    map,
    groups,
    settings: { seed: 0, cellSizeM: 0.05, stepFrequencyHz: 30 },
    schedule: {
      id: `walk-${map.id}`,
      name: map.name,
      mapId: map.id,
      experiment: { start: '2026-05-01T09:00', end: '2026-05-01T09:02' },
      settings: { pathTimeMargin: 1.2 },
      groupBindings: groups.map(({ id }, i) => ({
        groupId: id, startPointId: starts[i]!.id, count: 1,
      })),
      records: groups.map(({ id }) => ({
        id: `walk-${id}`,
        groupId: id,
        destinationPointId: goal.id,
        interval: { start: '09:00', end: '09:03' },
        rule: { kind: 'date', date: '2026-05-01' },
      })),
    },
  }
}

type Passage = {
  agentId: string
  entrance: number | null
  center: number | null
  exit: number | null
  door: number | null
}

const sectionNames = Object.keys(sections) as (keyof typeof sections)[]

/** Передавать как hooks с первого шага. Времена в секундах от старта. */
export function createBottleneckMeter(width: number) {
  const agents = createScheduleAgents(makeBottleneck(width))
  const previous = agents.map(agent => ({ ...agent.startPosition }))
  const times: Passage[] = agents.map(({ id }) => ({
    agentId: id, entrance: null, center: null, exit: null, door: null,
  }))
  let steps = 0
  function onStep(step: SimulationStepObservation) {
    if (step.stepIndex !== steps || step.state.x.length !== times.length) {
      throw new Error('Нарушена последовательность шагов или состав участников')
    }
    steps++
    for (let i = 0; i < times.length; i++) {
      if (!step.activeMask[i]) continue
      const from = previous[i]!
      const x = step.state.x[i]!
      const y = step.state.y[i]!
      const passage = times[i]!
      for (const key of sectionNames) {
        const line = sections[key]
        if (passage[key] !== null || from.y >= line || y < line) continue
        const fraction = (line - from.y) / (y - from.y)
        const crossingX = from.x + fraction * (x - from.x)
        if (Math.abs(crossingX - axisX) <= width / 2) {
          passage[key] = (step.stepIndex + fraction) * step.dtSeconds
        }
      }
      from.x = x
      from.y = y
    }
    for (const event of step.roomEvents) {
      if (event.kind === 'entry' && event.pointId === goal.id) {
        times[event.agentIndex]!.door ??=
          step.stepIndex * step.dtSeconds + (event.timeMs - step.timeStartMs) / 1000
      }
    }
  }

  function result() {
    const centers = times.flatMap(t => t.center === null ? [] : [t.center])
    const durationS = centers.length >= 2 ? Math.max(...centers) - Math.min(...centers) : null
    const missing = (key: keyof Omit<Passage, 'agentId'>) =>
      times.filter(t => t[key] === null).map(t => t.agentId)
    return {
      widthM: width, steps, count: times.length, crossed: centers.length, durationS,
      specificFlow: centers.length === times.length && durationS !== null && durationS > 0
        ? centers.length / (durationS * width) : null,
      missing: {
        entrance: missing('entrance'), center: missing('center'),
        exit: missing('exit'), door: missing('door'),
      },
      times: times.map(t => ({ ...t })),
    }
  }
  return { onStep, result }
}

export function runBottleneck(width: number) {
  const launch = createSimulationLaunchSnapshot(makeBottleneck(width))
  if (!launch.ok) throw new Error(JSON.stringify(launch.validation))
  const meter = createBottleneckMeter(width)
  const run = new SimulationRun(launch.snapshot, { hooks: meter })
  for (const _progress of run.prepare()) { /* подготовка до первого шага */ }
  while (run.completedSteps < run.totalSteps) run.step()
  return {
    ...meter.result(),
    elapsedS: run.elapsedSeconds,
    settings: run.appliedSettings,
    pedestrian: { ...pedestrian },
    initialDensityM2: 60 / (4 * 4.5),
    sectionYM: { ...sections },
    destination: structuredClone(goal),
    method: 'Seyfried et al., physics/0702004, табл. 2: первое пересечение центром агента в направлении +Y, линейная интерполяция шага, с от старта. Js = 60 / (b · (tпосл − tперв)) в середине прохода, только для полной выборки. Door — событие входа в виртуальное помещение.',
  }
}
