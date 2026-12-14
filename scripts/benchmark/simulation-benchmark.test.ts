import { writeFileSync } from 'node:fs'
import os from 'node:os'
import { describe, expect, it } from 'vitest'
import {
  createSimulationLaunchSnapshot,
  SimulationRun,
  type SimulationLaunchInput,
  type SimulationStepObservation,
} from '@/engine/core'
import { checkPosition } from '@/engine/geometry'
import type { Vec2 } from '@/models/common'
import type { GroupEntity } from '@/models/group'
import type { MapEntity, MapObstacle, MapPoint } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'

const benchmarkEnabled = process.env.RUN_SIM_BENCH === '1'

const MAP_SIZE_M = 100
const ACTIVE_AGENTS = [2_000, 10_000]
const GOALS = 50
const GRID_CELL_SIZE_M = 0.2
const STEP_FREQUENCY_HZ = 30
const SEED = 20261215
const PERIOD = {
  start: '2026-05-01T09:00',
  end: '2026-05-01T09:01',
}
const RECORDING_INTERVAL_SECONDS = 1
const WARMUP_STEPS = 30
const MEASURED_STEPS = 300
const MAX_AGENT_RADIUS_M = 0.35
const POINT_CLEARANCE_M = MAX_AGENT_RADIUS_M + GRID_CELL_SIZE_M * 2.5

function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} должен быть положительным целым числом`)
  }
  return value
}

function nonNegativeIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} должен быть неотрицательным целым числом`)
  }
  return value
}

function positiveFloatEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} должен быть положительным конечным числом`)
  }
  return value
}

function parseAgentsEnv(fallback: readonly number[]): number[] {
  const raw = process.env.BENCH_AGENTS
  if (raw === undefined || raw.trim() === '') return [...fallback]
  const values = raw.split(',').map((part) => Number(part.trim()))
  if (
    values.length === 0 ||
    values.some((value) => !Number.isInteger(value) || value < 1)
  ) {
    throw new RangeError(
      'BENCH_AGENTS должен быть списком положительных целых чисел через запятую',
    )
  }
  return values
}

function evenlySpaced<T>(items: readonly T[], count: number): T[] {
  if (count < 1 || items.length < count) {
    throw new Error(`Недостаточно кандидатов: ${items.length} < ${count}`)
  }
  if (count === 1) return [items[0]!]
  const result: T[] = []
  const step = (items.length - 1) / (count - 1)
  for (let index = 0; index < count; index += 1) {
    result.push(items[Math.round(index * step)]!)
  }
  return result
}

function buildObstacles(sizeM: number): MapObstacle[] {
  const inset = sizeM * 0.16
  const width = sizeM * 0.09
  const height = sizeM * 0.07
  const origins: readonly [number, number][] = [
    [inset, inset],
    [sizeM - inset - width, inset],
    [inset, sizeM - inset - height],
    [sizeM - inset - width, sizeM - inset - height],
  ]
  return origins.map(([x, y], index) => ({
    id: `block-${index}`,
    name: `block-${index}`,
    closed: true,
    vertices: [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
  }))
}

function collectPointCandidates(
  baseMap: MapEntity,
  sizeM: number,
): Vec2[] {
  // Сетка кандидатов не зависит от навигационной сетки: это только
  // детерминированное размещение точек карты вне препятствий и границ.
  const divisions = 25
  const margin = sizeM * 0.05
  const step = (sizeM - margin * 2) / (divisions - 1)
  const candidates: Vec2[] = []
  for (let row = 0; row < divisions; row += 1) {
    for (let column = 0; column < divisions; column += 1) {
      const position = {
        x: margin + column * step,
        y: margin + row * step,
      }
      if (checkPosition(baseMap, position, POINT_CLEARANCE_M).allowed) {
        candidates.push(position)
      }
    }
  }
  return candidates
}

interface SceneConfig {
  readonly mapSizeM: number
  readonly agentCount: number
  readonly goalCount: number
}

interface BenchmarkScene {
  readonly map: MapEntity
  readonly groups: GroupEntity[]
  readonly schedule: ScheduleEntity
  readonly goalIds: readonly string[]
  readonly startPointIds: readonly string[]
  readonly agentsPerGroup: readonly number[]
}

function buildScene(config: SceneConfig): BenchmarkScene {
  const { mapSizeM, agentCount, goalCount } = config
  if (agentCount < goalCount) {
    throw new RangeError(
      `Число агентов (${agentCount}) должно быть не меньше числа целей (${goalCount})`,
    )
  }
  const baseMap: MapEntity = {
    id: 'benchmark-floor',
    name: `Этаж ${mapSizeM} × ${mapSizeM} м`,
    bounds: { x: 0, y: 0, width: mapSizeM, height: mapSizeM },
    obstacles: buildObstacles(mapSizeM),
    points: [],
  }
  const startPointCount = goalCount
  const totalPoints = goalCount + startPointCount
  const candidates = collectPointCandidates(baseMap, mapSizeM)
  if (candidates.length < totalPoints) {
    throw new RangeError(
      `Недостаточно допустимых позиций для ${totalPoints} точек: ${candidates.length}`,
    )
  }
  const selected = evenlySpaced(candidates, totalPoints)
  const goalPositions = selected.filter((_, index) => index % 2 === 0)
  const startPositions = selected.filter((_, index) => index % 2 === 1)
  if (goalPositions.length !== goalCount || startPositions.length !== startPointCount) {
    throw new Error('Не удалось разделить позиции целей и стартов')
  }
  const goalIds = goalPositions.map((_, index) => `goal-${index}`)
  const startPointIds = startPositions.map((_, index) => `start-${index}`)
  const points: MapPoint[] = [
    ...goalPositions.map((position, index) => ({
      id: goalIds[index]!,
      name: `Цель ${index}`,
      position: { x: position.x, y: position.y },
      room: { capacity: 500, throughput: 2 },
    })),
    ...startPositions.map((position, index) => ({
      id: startPointIds[index]!,
      name: `Старт ${index}`,
      position: { x: position.x, y: position.y },
      room: { capacity: 500, throughput: 2 },
    })),
  ]
  const map: MapEntity = { ...baseMap, points }

  const baseCount = Math.floor(agentCount / goalCount)
  const remainder = agentCount % goalCount
  const groups: GroupEntity[] = []
  const agentsPerGroup: number[] = []
  const bindings: ScheduleEntity['groupBindings'] = []
  const records: ScheduleEntity['records'] = []
  let agentIndex = 0

  for (let groupIndex = 0; groupIndex < goalCount; groupIndex += 1) {
    const count = baseCount + (groupIndex < remainder ? 1 : 0)
    const groupId = `group-${groupIndex}`
    const members = Array.from({ length: count }, (_, memberIndex) => {
      const index = agentIndex
      agentIndex += 1
      return {
        id: `agent-${index}`,
        fullName: `Агент ${index}`,
        // Тот же диапазон радиусов и скоростей, что в эталонных замерах движка.
        radiusM: 0.2 + (index % 16) * 0.01,
        maxSpeedMps: 1.2 + (index % 7) * 0.08,
        accelerationMps2: 1.5,
      }
    })
    agentsPerGroup.push(count)
    groups.push({
      id: groupId,
      name: `Группа ${groupIndex}`,
      members,
    })
    bindings.push({
      groupId,
      startPointId: startPointIds[groupIndex]!,
      count,
    })
    records.push({
      id: `record-${groupIndex}`,
      groupId,
      destinationPointId: goalIds[groupIndex]!,
      interval: { start: '09:00', end: '09:01' },
      rule: { kind: 'date', date: '2026-05-01' },
    })
  }
  if (agentIndex !== agentCount) {
    throw new Error(`Создано ${agentIndex} агентов вместо ${agentCount}`)
  }

  const schedule: ScheduleEntity = {
    id: 'benchmark-schedule',
    name: 'Замер реальной симуляции',
    mapId: map.id,
    experiment: PERIOD,
    groupBindings: bindings,
    records,
    settings: { pathTimeMargin: 1.2 },
  }
  return { map, groups, schedule, goalIds, startPointIds, agentsPerGroup }
}

function readMemory(): Record<string, number> | null {
  if (typeof process === 'undefined' || typeof process.memoryUsage !== 'function') {
    return null
  }
  const usage = process.memoryUsage()
  return {
    rssBytes: usage.rss,
    heapTotalBytes: usage.heapTotal,
    heapUsedBytes: usage.heapUsed,
    externalBytes: usage.external,
    arrayBuffersBytes: usage.arrayBuffers,
  }
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

function percentileNearestRank(
  sortedAscending: readonly number[],
  fraction: number,
): number {
  const rank = Math.max(1, Math.ceil(fraction * sortedAscending.length))
  return sortedAscending[Math.min(rank, sortedAscending.length) - 1]!
}

function stepSummary(samplesMs: readonly number[]) {
  if (samplesMs.length === 0) {
    throw new RangeError('Нет измеренных шагов')
  }
  const sorted = [...samplesMs].sort((left, right) => left - right)
  const totalMs = samplesMs.reduce((sum, value) => sum + value, 0)
  const medianMs = percentileNearestRank(sorted, 0.5)
  const p95Ms = percentileNearestRank(sorted, 0.95)
  return {
    samples: samplesMs.length,
    percentileMethod: 'nearest-rank',
    medianMs: round4(medianMs),
    p95Ms: round4(p95Ms),
    meanMs: round4(totalMs / samplesMs.length),
    minMs: round4(sorted[0]!),
    maxMs: round4(sorted[sorted.length - 1]!),
    measuredWallMs: round4(totalMs),
    actualStepsPerSecond: round4((samplesMs.length * 1000) / totalMs),
  }
}

function observationActivity(observation: SimulationStepObservation): {
  readonly active: number
  readonly assignedGoals: number
  readonly uniqueGoals: number
} {
  let active = 0
  let assignedGoals = 0
  const goals = new Set<string>()
  for (let index = 0; index < observation.activeMask.length; index += 1) {
    if (observation.activeMask[index] === 1) active += 1
    const goal = observation.goalPointIds[index]
    if (goal !== null && goal !== undefined) {
      assignedGoals += 1
      goals.add(goal)
    }
  }
  return { active, assignedGoals, uniqueGoals: goals.size }
}

interface BenchmarkConfig {
  readonly smoke: boolean
  readonly agentCounts: readonly number[]
  readonly mapSizeM: number
  readonly goalCount: number
  readonly warmupSteps: number
  readonly measuredSteps: number
  readonly recordingIntervalSeconds: number
}

function readConfig(): BenchmarkConfig {
  const smoke = process.env.BENCH_SMOKE === '1'
  return {
    smoke,
    agentCounts: parseAgentsEnv(smoke ? [40] : ACTIVE_AGENTS),
    mapSizeM: positiveIntEnv('BENCH_MAP_SIZE_M', smoke ? 20 : MAP_SIZE_M),
    goalCount: positiveIntEnv('BENCH_GOALS', smoke ? 4 : GOALS),
    warmupSteps: nonNegativeIntEnv('BENCH_WARMUP_STEPS', smoke ? 2 : WARMUP_STEPS),
    measuredSteps: positiveIntEnv('BENCH_MEASURED_STEPS', smoke ? 15 : MEASURED_STEPS),
    recordingIntervalSeconds: positiveFloatEnv(
      'BENCH_RECORDING_INTERVAL_SECONDS',
      smoke ? 0.2 : RECORDING_INTERVAL_SECONDS,
    ),
  }
}

function environmentInfo(): Record<string, unknown> {
  return {
    node: process.version,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model ?? null,
    cpuCount: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    loadAverage: os.loadavg(),
    processMemoryUsageAvailable:
      typeof process.memoryUsage === 'function',
    gcExposed:
      typeof (globalThis as { gc?: unknown }).gc === 'function',
  }
}

async function runScenario(
  config: BenchmarkConfig,
  agentCount: number,
): Promise<Record<string, unknown>> {
  const sceneStartedAt = performance.now()
  const scene = buildScene({
    mapSizeM: config.mapSizeM,
    agentCount,
    goalCount: config.goalCount,
  })
  const input: SimulationLaunchInput = {
    map: scene.map,
    groups: scene.groups,
    schedule: scene.schedule,
    settings: {
      seed: SEED,
      stepFrequencyHz: STEP_FREQUENCY_HZ,
      cellSizeM: GRID_CELL_SIZE_M,
    },
    renderEnabled: false,
    recordingIntervalSeconds: config.recordingIntervalSeconds,
  }
  const launchResult = createSimulationLaunchSnapshot(input)
  if (!launchResult.ok) {
    throw new Error(
      `Запуск не прошёл проверку: ${JSON.stringify({
        issues: launchResult.validation.issues,
        diagnostics: launchResult.validation.diagnostics.map((item) => ({
          code: item.code,
          message: item.message,
        })),
      })}`,
    )
  }
  const launch = launchResult.snapshot
  const setupMs = performance.now() - sceneStartedAt
  const memoryBeforePrepare = readMemory()

  const constructStartedAt = performance.now()
  const run = new SimulationRun(launch)
  const runConstructionMs = performance.now() - constructStartedAt
  if (run.agentDescriptors.length !== agentCount) {
    throw new Error(
      `Активных агентов ${run.agentDescriptors.length}, ожидалось ${agentCount}`,
    )
  }
  if (run.totalSteps < config.warmupSteps + config.measuredSteps) {
    throw new RangeError(
      `Шагов запуска ${run.totalSteps} меньше, чем warmup+measured ` +
        `(${config.warmupSteps}+${config.measuredSteps})`,
    )
  }

  let progressEvents = 0
  const preparationStartedAt = performance.now()
  for (const progress of run.prepare()) {
    progressEvents += 1
    if (!progress || !Number.isFinite(progress.fraction)) {
      throw new Error('Некорректный прогресс подготовки расчёта')
    }
  }
  const preparationMs = performance.now() - preparationStartedAt
  if (!run.isPrepared) {
    throw new Error('SimulationRun не подготовлен после prepare()')
  }
  if (run.preparedGoalPointIds.length !== config.goalCount) {
    throw new Error(
      `Подготовлено целей ${run.preparedGoalPointIds.length}, ожидалось ${config.goalCount}`,
    )
  }
  if (run.unreachableGoalCount !== 0) {
    throw new Error(
      `Недостижимых целей ${run.unreachableGoalCount}: ${run.unreachableGoalIds.join(', ')}`,
    )
  }
  if (run.recordingFailure !== null) {
    throw new Error(`Ошибка записи после подготовки: ${run.recordingFailure}`)
  }

  const initialSnapshot = run.captureStateSnapshot()
  let initialActive = 0
  const initialGoals = new Set<string>()
  for (let index = 0; index < initialSnapshot.state.active.length; index += 1) {
    if (initialSnapshot.state.active[index] === 1) initialActive += 1
    const goal = initialSnapshot.goalPointIds[index]
    if (goal !== null) initialGoals.add(goal)
  }
  if (initialActive !== agentCount) {
    throw new Error(
      `Пустая/неактивная сцена: активных агентов ${initialActive} из ${agentCount}`,
    )
  }
  if (initialGoals.size !== config.goalCount) {
    throw new Error(
      `Сцена использует ${initialGoals.size} целей одновременно, ожидалось ${config.goalCount}`,
    )
  }

  let minActive = Number.POSITIVE_INFINITY
  let maxActive = 0
  let minAssignedGoals = Number.POSITIVE_INFINITY
  let minUniqueGoals = Number.POSITIVE_INFINITY
  const checkObservation = (observation: SimulationStepObservation): void => {
    const activity = observationActivity(observation)
    if (activity.active <= 0 || activity.assignedGoals <= 0) {
      throw new Error(
        `Неактивная сцена на шаге ${observation.completedSteps}: ` +
          `active=${activity.active}, assignedGoals=${activity.assignedGoals}`,
      )
    }
    minActive = Math.min(minActive, activity.active)
    maxActive = Math.max(maxActive, activity.active)
    minAssignedGoals = Math.min(minAssignedGoals, activity.assignedGoals)
    minUniqueGoals = Math.min(minUniqueGoals, activity.uniqueGoals)
  }

  for (let index = 0; index < config.warmupSteps; index += 1) {
    checkObservation(run.step())
  }
  const stepSamplesMs: number[] = []
  for (let index = 0; index < config.measuredSteps; index += 1) {
    const startedAt = performance.now()
    const observation = run.step()
    const elapsedMs = performance.now() - startedAt
    stepSamplesMs.push(elapsedMs)
    checkObservation(observation)
  }
  const stepTimings = stepSummary(stepSamplesMs)
  const snapshotsBeforeFinalize = run.recordingSnapshotCount
  if (snapshotsBeforeFinalize < 1) {
    throw new Error('Запись не сформировала ни одного снимка')
  }
  if (run.recordingFailure !== null) {
    throw new Error(`Ошибка записи: ${run.recordingFailure}`)
  }
  const memoryAfterRun = readMemory()

  const finalizeStartedAt = performance.now()
  const recordingBytes = await run.finalizeRecording()
  const recordingFinalizeMs = performance.now() - finalizeStartedAt
  if (run.recordingFailure !== null) {
    throw new Error(`Ошибка финализации записи: ${run.recordingFailure}`)
  }
  if (!run.isRecordingFinalized || recordingBytes.length === 0) {
    throw new Error('Запись не финализирована или пуста')
  }

  return {
    smoke: config.smoke,
    scenario: {
      mapBoundsM: {
        width: scene.map.bounds.width,
        height: scene.map.bounds.height,
      },
      mapAreaM2: scene.map.bounds.width * scene.map.bounds.height,
      obstacles: scene.map.obstacles.length,
      mapPoints: scene.map.points.length,
      goals: config.goalCount,
      startPoints: scene.startPointIds.length,
      groups: scene.groups.length,
      agentsPerGroup: {
        min: Math.min(...scene.agentsPerGroup),
        max: Math.max(...scene.agentsPerGroup),
      },
      activeAgents: agentCount,
      seed: SEED,
      stepFrequencyHz: STEP_FREQUENCY_HZ,
      stepSeconds: run.stepSeconds,
      cellSizeM: GRID_CELL_SIZE_M,
      renderEnabled: launch.renderEnabled,
      recordingIntervalSeconds: run.recordingIntervalSeconds,
      period: launch.period,
      launchTotalSteps: run.totalSteps,
      warmupSteps: config.warmupSteps,
      measuredSteps: config.measuredSteps,
      measuredModelSeconds: config.measuredSteps * run.stepSeconds,
      executedStepsIncludingWarmup: config.warmupSteps + config.measuredSteps,
      appliedSettings: launch.appliedSettings,
    },
    timings: {
      sceneAndLaunchMs: round4(setupMs),
      runConstructionMs: round4(runConstructionMs),
      preparationMs: round4(preparationMs),
      preparationProgressEvents: progressEvents,
      step: stepTimings,
      recordingFinalizeMs: round4(recordingFinalizeMs),
    },
    activity: {
      initialActiveAgents: initialActive,
      initialSimultaneousGoals: initialGoals.size,
      minActiveAgentsDuringSteps: minActive,
      maxActiveAgentsDuringSteps: maxActive,
      minAssignedGoalsDuringSteps: minAssignedGoals,
      minUniqueGoalsDuringSteps: minUniqueGoals,
      allMeasuredStepsActive: true,
    },
    recording: {
      snapshotsBeforeFinalize,
      snapshotsFinal: run.recordingSnapshotCount,
      bytes: recordingBytes.length,
      finalized: run.isRecordingFinalized,
      failure: run.recordingFailure,
    },
    memory: {
      available: memoryBeforePrepare !== null,
      beforePrepare: memoryBeforePrepare,
      afterRun: memoryAfterRun,
    },
  }
}

describe.runIf(benchmarkEnabled)('замер реальной симуляции без рендера', () => {
  it(
    'SimulationRun с записью: подготовка отдельно, медиана и p95 полного шага',
    async () => {
      const config = readConfig()
      const environment = environmentInfo()
      const results: Record<string, unknown>[] = []
      for (const agentCount of config.agentCounts) {
        const result = await runScenario(config, agentCount)
        results.push(result)
        // Отдельный вывод по сценарию помогает наблюдать длительный прогон.
        process.stdout.write(
          `SIMULATION_BENCHMARK_SCENARIO ${JSON.stringify(result)}\n`,
        )
      }
      const report = {
        kind: 'real-simulation-benchmark',
        note:
          'Полный шаг: SimulationRun.step() с планировщиком, помещениями, ' +
          'навигацией, физикой, аналитикой и встроенной записью без рендера. ' +
          'Подготовка измерена отдельно от шагов.',
        environment,
        config: {
          smoke: config.smoke,
          mapSizeM: config.mapSizeM,
          goalCount: config.goalCount,
          agentCounts: config.agentCounts,
          seed: SEED,
          stepFrequencyHz: STEP_FREQUENCY_HZ,
          cellSizeM: GRID_CELL_SIZE_M,
          renderEnabled: false,
          recordingIntervalSeconds: config.recordingIntervalSeconds,
          warmupSteps: config.warmupSteps,
          measuredSteps: config.measuredSteps,
        },
        results,
      }
      const serialized = JSON.stringify(report, null, 2)
      const outputPath = process.env.BENCH_OUTPUT
      if (outputPath !== undefined && outputPath.trim() !== '') {
        writeFileSync(outputPath, `${serialized}\n`, 'utf8')
      }
      process.stdout.write(`SIMULATION_BENCHMARK_REPORT ${serialized}\n`)

      expect(results).toHaveLength(config.agentCounts.length)
      for (const result of results) {
        const scenario = result.scenario as Record<string, unknown>
        const timings = result.timings as Record<string, unknown>
        const step = timings.step as Record<string, unknown>
        const activity = result.activity as Record<string, unknown>
        expect(scenario.activeAgents).toBeGreaterThan(0)
        expect(scenario.goals).toBe(config.goalCount)
        expect(scenario.renderEnabled).toBe(false)
        expect(scenario.mapBoundsM).toEqual({
          width: config.mapSizeM,
          height: config.mapSizeM,
        })
        expect(timings.preparationMs).toBeGreaterThan(0)
        expect(step.medianMs).toBeGreaterThan(0)
        expect(step.p95Ms).toBeGreaterThanOrEqual(step.medianMs)
        expect(step.actualStepsPerSecond).toBeGreaterThan(0)
        expect(activity.allMeasuredStepsActive).toBe(true)
        expect(activity.minActiveAgentsDuringSteps).toBeGreaterThan(0)
      }
    },
    3_600_000,
  )
})
