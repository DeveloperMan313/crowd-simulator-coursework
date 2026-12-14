import { describe, expect, it } from 'vitest'
import {
  SpatialHashGrid,
  type SpatialNeighborVisitor,
} from './index'

const benchmarkEnabled = process.env.RUN_SPATIAL_BENCH === '1'
const AGENT_COUNT = 10_000
const BOUNDS = { x: 0, y: 0, width: 100, height: 100 }
const CELL_SIZE_M = 2
const BOIDS_RADIUS_M = 2
const COLLISION_RADIUS_M = 0.5
const ITERATIONS = 12

function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000
  }
}

function buildRepresentativeScene(): { xs: Float64Array; ys: Float64Array } {
  const random = createRandom(20261214)
  const xs = new Float64Array(AGENT_COUNT)
  const ys = new Float64Array(AGENT_COUNT)
  const side = Math.sqrt(AGENT_COUNT)
  for (let index = 0; index < AGENT_COUNT; index += 1) {
    const column = index % side
    const row = Math.floor(index / side)
    // Равномерная плотность 1 чел/м² с небольшим разбросом внутри ячейки 1×1 м.
    xs[index] = (column + 0.5 + (random() - 0.5) * 0.8) * (BOUNDS.width / side)
    ys[index] = (row + 0.5 + (random() - 0.5) * 0.8) * (BOUNDS.height / side)
  }
  return { xs, ys }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]!
}

describe.runIf(benchmarkEnabled)('замер пространственного индекса', () => {
  it('100 × 100 м, 10 000 активных агентов: перестроение, Boids 2 м и коллизии 0.5 м', () => {
    const { xs, ys } = buildRepresentativeScene()
    const grid = new SpatialHashGrid({ bounds: BOUNDS, cellSizeM: CELL_SIZE_M })
    const rebuildMs: number[] = []
    const boidsMs: number[] = []
    const collisionMs: number[] = []
    const stepMs: number[] = []
    let boidsNeighborSum = 0
    let collisionNeighborSum = 0
    const visitor: SpatialNeighborVisitor = () => undefined

    for (let iteration = 0; iteration < ITERATIONS + 1; iteration += 1) {
      for (let index = 0; index < AGENT_COUNT; index += 1) {
        // Небольшое смещение на шаг, чтобы каждое перестроение видело новые позиции.
        xs[index] = xs[index]! + 0.001
        if (xs[index]! >= BOUNDS.width) xs[index] = BOUNDS.x + 0.001
        ys[index] = ys[index]! + 0.0005
        if (ys[index]! >= BOUNDS.height) ys[index] = BOUNDS.y + 0.0005
      }

      const stepStart = performance.now()
      const rebuildStart = performance.now()
      grid.rebuild(AGENT_COUNT, xs, ys)
      const rebuildEnd = performance.now()

      const boidsStart = performance.now()
      let boidsNeighbors = 0
      for (let index = 0; index < AGENT_COUNT; index += 1) {
        boidsNeighbors += grid.forEachNeighbors(index, BOIDS_RADIUS_M, visitor)
      }
      const boidsEnd = performance.now()

      const collisionStart = performance.now()
      let collisionNeighbors = 0
      for (let index = 0; index < AGENT_COUNT; index += 1) {
        collisionNeighbors += grid.forEachNeighbors(
          index,
          COLLISION_RADIUS_M,
          visitor,
        )
      }
      const collisionEnd = performance.now()
      const stepEnd = performance.now()

      if (iteration > 0) {
        rebuildMs.push(rebuildEnd - rebuildStart)
        boidsMs.push(boidsEnd - boidsStart)
        collisionMs.push(collisionEnd - collisionStart)
        stepMs.push(stepEnd - stepStart)
        boidsNeighborSum += boidsNeighbors
        collisionNeighborSum += collisionNeighbors
      }
    }

    const measuredIterations = ITERATIONS
    const result = {
      agents: AGENT_COUNT,
      boundsM: `${BOUNDS.width}x${BOUNDS.height}`,
      cellSizeM: CELL_SIZE_M,
      columns: grid.columns,
      rows: grid.rows,
      cellCount: grid.cellCount,
      iterations: measuredIterations,
      rebuildMs: Number(median(rebuildMs).toFixed(3)),
      boidsQueryMs: Number(median(boidsMs).toFixed(3)),
      collisionQueryMs: Number(median(collisionMs).toFixed(3)),
      totalStepMs: Number(median(stepMs).toFixed(3)),
      boidsAverageNeighbors: Number(
        (boidsNeighborSum / (AGENT_COUNT * measuredIterations)).toFixed(2),
      ),
      collisionAverageNeighbors: Number(
        (collisionNeighborSum / (AGENT_COUNT * measuredIterations)).toFixed(2),
      ),
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)

    expect(grid.activeAgentCount).toBe(AGENT_COUNT)
    expect(result.boidsAverageNeighbors).toBeGreaterThan(1)
    expect(result.boidsAverageNeighbors).toBeLessThan(100)
    expect(result.collisionAverageNeighbors).toBeGreaterThanOrEqual(0)
    expect(result.collisionAverageNeighbors).toBeLessThan(10)
  }, 120_000)
})
