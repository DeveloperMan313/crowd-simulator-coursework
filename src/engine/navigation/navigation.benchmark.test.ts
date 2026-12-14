import { describe, expect, it } from 'vitest'
import type { Vec2 } from '@/models/common'
import type { MapEntity, MapObstacle, MapPoint } from '@/models/map'
import { checkPosition, validateMapGeometry } from '@/engine/geometry'
import {
  DEFAULT_GRID_CELL_SIZE_M,
  estimateNavigationMemory,
  prepareNavigation,
  resolveMaxActiveRadius,
  type NavigationProgress,
} from './index'

const benchmarkEnabled = process.env.RUN_NAV_BENCH === '1'

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function buildBaseMap(): MapEntity {
  const obstacles: MapObstacle[] = []
  // Длинные перегородки и заполненные препятствия на этаже 100 × 100 м.
  for (let index = 0; index < 8; index += 1) {
    const x = 10 + index * 10
    obstacles.push({
      id: `wall-${index}`,
      name: `wall-${index}`,
      closed: false,
      vertices: [
        { x, y: 10 + (index % 3) * 5 },
        { x, y: 70 + (index % 4) * 5 },
      ],
    })
  }
  for (let index = 0; index < 6; index += 1) {
    const x = 8 + index * 15
    const y = 15 + (index % 3) * 25
    obstacles.push({
      id: `block-${index}`,
      name: `block-${index}`,
      closed: true,
      vertices: [
        { x, y },
        { x: x + 8, y },
        { x: x + 8, y: y + 6 },
        { x, y: y + 6 },
      ],
    })
  }
  return {
    id: 'benchmark-map',
    name: 'Representative 100x100',
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    obstacles,
    points: [],
  }
}

function collectValidPositions(
  map: MapEntity,
  radiusM: number,
  stepM: number,
): Vec2[] {
  const result: Vec2[] = []
  for (let y = stepM; y < map.bounds.height; y += stepM) {
    for (let x = stepM; x < map.bounds.width; x += stepM) {
      const position = { x, y }
      if (checkPosition(map, position, radiusM).allowed) {
        result.push(position)
      }
    }
  }
  return result
}

function evenlySpaced<T>(items: readonly T[], count: number): T[] {
  if (items.length < count) {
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

interface Scene {
  readonly map: MapEntity
  readonly positions: readonly Vec2[]
  readonly goals: readonly string[]
}

function buildRepresentativeScene(maxRadiusM: number): Scene {
  const base = buildBaseMap()
  const pointRadius = maxRadiusM + DEFAULT_GRID_CELL_SIZE_M * 2.5
  const pointCandidates = collectValidPositions(base, pointRadius, 5)
  const pointPositions = evenlySpaced(pointCandidates, 50)
  const points: MapPoint[] = pointPositions.map((position, index) => ({
    id: `point-${index}`,
    name: `point-${index}`,
    position: { ...position },
    room: { capacity: 500, throughput: 2 },
  }))
  const map: MapEntity = { ...base, points }
  const validation = validateMapGeometry(map)
  if (!validation.valid) {
    throw new Error(
      `Сцена не проходит validateMapGeometry: ${validation.issues
        .map((issue) => issue.code)
        .join(', ')}`,
    )
  }
  const startRadius = maxRadiusM + DEFAULT_GRID_CELL_SIZE_M * 2.5
  const startCandidates = collectValidPositions(map, startRadius, 0.7)
  const positions = evenlySpaced(startCandidates, 10_000)
  const goals = positions.map((_, index) => points[index % points.length]!.id)
  return { map, positions, goals }
}

function medianAndRange(runsMs: readonly number[]): {
  runsMs: number[]
  medianMs: number
  minMs: number
  maxMs: number
} {
  const sorted = [...runsMs].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  const median =
    sorted.length % 2 === 0
      ? (sorted[middle - 1]! + sorted[middle]!) / 2
      : sorted[middle]!
  return {
    runsMs: runsMs.map(round3),
    medianMs: round3(median),
    minMs: round3(sorted[0]!),
    maxMs: round3(sorted[sorted.length - 1]!),
  }
}

describe.runIf(benchmarkEnabled)('замер подготовки и запросов навигации', () => {
  it('100 × 100 м, 50 достижимых целей, 10 000 допустимых стартов', () => {
    const activeParticipants = Array.from({ length: 10_000 }, (_, index) => ({
      radiusM: 0.2 + (index % 16) * 0.01,
    }))
    const maxRadiusM = resolveMaxActiveRadius(activeParticipants)
    const scene = buildRepresentativeScene(maxRadiusM)
    expect(maxRadiusM).toBeCloseTo(0.35, 10)
    expect(validateMapGeometry(scene.map).valid).toBe(true)
    expect(scene.map.points).toHaveLength(50)
    for (const point of scene.map.points) {
      expect(checkPosition(scene.map, point.position, maxRadiusM).allowed).toBe(
        true,
      )
    }
    for (const position of scene.positions) {
      expect(checkPosition(scene.map, position, maxRadiusM).allowed).toBe(true)
    }
    expect(scene.positions).toHaveLength(10_000)
    expect(scene.goals).toHaveLength(10_000)

    const preparationRunsMs: number[] = []
    let progressEvents = 0
    let system = prepareNavigation({
      map: scene.map,
      activeParticipants,
      goalPointIds: scene.map.points.map((point) => point.id),
    })
    expect(system.fields.size).toBe(50)
    expect(system.unreachableGoalCount).toBe(0)
    for (const field of system.fields.values()) {
      expect(field.status).toBe('ready')
      expect(field.directions).not.toBeNull()
    }

    // Первый прогрев отдельно не учитывается; далее — повторы на идентичной сцене.
    for (let run = 0; run < 3; run += 1) {
      progressEvents = 0
      const startedAt = performance.now()
      system = prepareNavigation(
        {
          map: scene.map,
          activeParticipants,
          goalPointIds: scene.map.points.map((point) => point.id),
        },
        {
          onProgress: (_progress: NavigationProgress) => {
            progressEvents += 1
          },
        },
      )
      preparationRunsMs.push(performance.now() - startedAt)
    }
    expect(system.fields.size).toBe(50)
    expect(system.unreachableGoalCount).toBe(0)
    expect(progressEvents).toBeGreaterThan(50)

    const memory = estimateNavigationMemory(system)
    expect(memory.goalCount).toBe(50)
    expect(memory.readyFieldCount).toBe(50)
    expect(memory.unreachableFieldCount).toBe(0)
    expect(memory.fieldBytes).toBe(
      system.grid.cellCount * system.fields.size,
    )

    let checksum = 0
    const runCrowdQuery = (): { ms: number; unreachable: number } => {
      let unreachable = 0
      let sumX = 0
      let sumY = 0
      const startedAt = performance.now()
      for (let index = 0; index < 10_000; index += 1) {
        const sample = system.sampleDirection(
          scene.goals[index]!,
          scene.positions[index]!,
        )
        if (sample.status === 'ok') {
          sumX += sample.direction.x
          sumY += sample.direction.y
        } else {
          unreachable += 1
        }
      }
      const elapsed = performance.now() - startedAt
      checksum += sumX + sumY + unreachable
      return { ms: elapsed, unreachable }
    }

    const warmupUnreachable: number[] = []
    for (let warmup = 0; warmup < 2; warmup += 1) {
      warmupUnreachable.push(runCrowdQuery().unreachable)
    }
    const queryRunsMs: number[] = []
    const queryUnreachable: number[] = []
    for (let run = 0; run < 5; run += 1) {
      const result = runCrowdQuery()
      queryRunsMs.push(result.ms)
      queryUnreachable.push(result.unreachable)
    }
    expect(warmupUnreachable).toEqual([0, 0])
    expect(queryUnreachable).toEqual([0, 0, 0, 0, 0])
    expect(Number.isFinite(checksum)).toBe(true)

    const goalHandles = scene.map.points.map((point) =>
      system.getGoalHandle(point.id),
    )
    const directionBuffer = new Float64Array(2)
    const cellBuffer = new Int32Array(1)
    let bufferedChecksum = 0
    const runBufferedCrowdQuery = (): {
      ms: number
      failed: number
    } => {
      let failed = 0
      let sumX = 0
      let sumY = 0
      const startedAt = performance.now()
      for (let index = 0; index < 10_000; index += 1) {
        const handle = goalHandles[index % goalHandles.length]!
        const code = handle.sampleDirectionInto(
          scene.positions[index]!.x,
          scene.positions[index]!.y,
          maxRadiusM,
          directionBuffer,
          0,
          cellBuffer,
        )
        if (code === 1 || code === 2) {
          sumX += directionBuffer[0]!
          sumY += directionBuffer[1]!
        } else {
          failed += 1
        }
      }
      const elapsed = performance.now() - startedAt
      bufferedChecksum += sumX + sumY + failed
      return { ms: elapsed, failed }
    }
    const bufferedWarmupFailed: number[] = []
    for (let warmup = 0; warmup < 2; warmup += 1) {
      bufferedWarmupFailed.push(runBufferedCrowdQuery().failed)
    }
    const bufferedRunsMs: number[] = []
    const bufferedFailed: number[] = []
    for (let run = 0; run < 5; run += 1) {
      const result = runBufferedCrowdQuery()
      bufferedRunsMs.push(result.ms)
      bufferedFailed.push(result.failed)
    }
    expect(bufferedWarmupFailed).toEqual([0, 0])
    expect(bufferedFailed).toEqual([0, 0, 0, 0, 0])
    expect(Number.isFinite(bufferedChecksum)).toBe(true)

    const preparation = medianAndRange(preparationRunsMs)
    const querySummary = medianAndRange(queryRunsMs)
    const queries = {
      ...querySummary,
      warmupRuns: 2,
      agentsPerRun: 10_000,
      unreachablePerRun: queryUnreachable,
      perAgentUsAtMedian: round3((querySummary.medianMs / 10_000) * 1000),
    }
    const bufferedSummary = medianAndRange(bufferedRunsMs)
    const queriesBuffered = {
      ...bufferedSummary,
      warmupRuns: 2,
      agentsPerRun: 10_000,
      failedPerRun: bufferedFailed,
      perAgentUsAtMedian: round3(
        (bufferedSummary.medianMs / 10_000) * 1000,
      ),
    }

    process.stdout.write(
      `${JSON.stringify(
        {
          scene: {
            boundsM: {
              width: scene.map.bounds.width,
              height: scene.map.bounds.height,
            },
            cellSizeM: system.cellSizeM,
            cellCount: system.grid.cellCount,
            obstacles: scene.map.obstacles.length,
            goals: system.fields.size,
            readyFields: memory.readyFieldCount,
            activeAgents: activeParticipants.length,
            maxRadiusM: system.maxRadiusM,
            validMapGeometry: true,
            validStartPositions: scene.positions.length,
          },
          preparation,
          queries,
          queriesBuffered,
          memory,
        },
        null,
        2,
      )}\n`,
    )
  }, 600_000)
})
