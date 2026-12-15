import { createSimulationLaunchSnapshot, SimulationRun } from '@/engine/core'
import { readCrowdrec } from '@/engine/recording'
import { hz } from './batch-plan'
import { campusLaunch, sectionMeter, summarizeTrips } from './campus'
import { createBottleneckMeter, makeBottleneck } from './bottleneck'
import { verify, type Job, type Update } from './record-plan'

const send = (update: Update) => postMessage(update)

function bottleneckLaunch(width: number) {
  const launch = createSimulationLaunchSnapshot(makeBottleneck(width))
  if (!launch.ok) throw new Error(JSON.stringify(launch.validation))
  return launch.snapshot
}

function campusMetrics(run: SimulationRun, { crossings }: ReturnType<typeof sectionMeter>) {
  const west = crossings.filter(c => c.direction === 'west').length
  const { averageDensity, peakDensity, averageSpeedMps } = run.getAnalyticsSummary('corridor')!.metrics
  return {
    crossings,
    summary: {
      ...summarizeTrips(run.getResearchReport(), run.periodStartMs + 300000),
      west, east: crossings.length - west, averageDensity, peakDensity, averageSpeedMps,
    },
  }
}

async function record({ scenario, expected }: Job) {
  const campus = scenario.kind === 'campus'
  const launch = campus ? campusLaunch(scenario) : bottleneckLaunch(scenario.width)
  const meter = campus ? sectionMeter(scenario.count + scenario.counter)
    : createBottleneckMeter(scenario.width)
  const interval = campus ? 1 : 0.1
  const run = new SimulationRun({ ...launch, recordingIntervalSeconds: interval }, {
    hooks: { onStep: 'observe' in meter ? meter.observe : meter.onStep },
  })
  verify(run.appliedSettings, expected.settings, 'settings')
  if (expected.steps > run.totalSteps) throw new Error('Эталон длиннее периода запуска')
  let phase = ''
  for (const p of run.prepare()) {
    if (phase !== p.phase) send({ progress: `Подготовка: ${phase = p.phase}` })
  }
  while (run.completedSteps < expected.steps) {
    run.step()
    if (run.completedSteps % (5 * hz) === 0) {
      send({ progress: `${run.completedSteps} / ${expected.steps} шагов` })
    }
  }
  const metrics = 'observe' in meter ? campusMetrics(run, meter) : meter.result()
  verify({ ...metrics, steps: run.completedSteps, settings: run.appliedSettings }, expected)
  send({ progress: 'Метрики совпали · проверка файла' })
  const bytes = await run.finalizeRecording()
  const file = await readCrowdrec(bytes)
  const last = await file.getSnapshot(file.snapshotCount - 1)
  if (file.formatVersion !== 2 || !file.finalized || last.step !== expected.steps
    || file.snapshotCount !== 1 + Math.ceil(expected.steps / (hz * interval))) {
    throw new Error('Неверная версия или сетка снимков')
  }
  send({ blob: new Blob([bytes.slice()]), frames: file.snapshotCount })
}

self.onmessage = ({ data }: MessageEvent<Job>) => {
  record(data).catch(error => send({ error: String(error) }))
}
