import { describe, expect, it } from 'vitest'
import type { MapEntity } from '@/models/map'
import { PhysicsWorld } from './index'

const benchmarkEnabled = process.env.RUN_PHYSICS_BENCH === '1'
const AGENT_COUNT = 10_000
const BOUNDS = { x: 0, y: 0, width: 100, height: 100 }
const DT = 1 / 30
const WARMUP_STEPS = 10
const MEASURED_STEPS = 20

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

function buildScene(): {
  map: MapEntity
  x: Float64Array
  y: Float64Array
  radiusM: Float64Array
  maxSpeedMps: Float64Array
  accelerationMps2: Float64Array
  directionX: Float64Array
  directionY: Float64Array
  active: Uint8Array
} {
  const map: MapEntity = {
    id: 'physics-benchmark-map',
    name: 'Physics 100x100',
    bounds: BOUNDS,
    obstacles: [],
    points: [],
  }
  const random = createRandom(20261215)
  const x = new Float64Array(AGENT_COUNT)
  const y = new Float64Array(AGENT_COUNT)
  const radiusM = new Float64Array(AGENT_COUNT)
  const maxSpeedMps = new Float64Array(AGENT_COUNT)
  const accelerationMps2 = new Float64Array(AGENT_COUNT)
  const directionX = new Float64Array(AGENT_COUNT)
  const directionY = new Float64Array(AGENT_COUNT)
  const active = new Uint8Array(AGENT_COUNT).fill(1)
  const side = Math.sqrt(AGENT_COUNT)
  const centerX = BOUNDS.width / 2
  const centerY = BOUNDS.height / 2

  for (let index = 0; index < AGENT_COUNT; index += 1) {
    const column = index % side
    const row = Math.floor(index / side)
    const px = (column + 0.5 + (random() - 0.5) * 0.8) * (BOUNDS.width / side)
    const py = (row + 0.5 + (random() - 0.5) * 0.8) * (BOUNDS.height / side)
    x[index] = px
    y[index] = py
    radiusM[index] = 0.2 + (index % 16) * 0.01
    maxSpeedMps[index] = 1.2 + (index % 7) * 0.08
    accelerationMps2[index] = 1.5
    // Заранее подставленное навигационное поле: плавно к центру зала.
    const dx = centerX - px
    const dy = centerY - py
    const length = Math.hypot(dx, dy)
    if (length > 1e-9) {
      directionX[index] = dx / length
      directionY[index] = dy / length
    } else {
      directionX[index] = 1
      directionY[index] = 0
    }
  }

  return {
    map,
    x,
    y,
    radiusM,
    maxSpeedMps,
    accelerationMps2,
    directionX,
    directionY,
    active,
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]!
}

describe.runIf(benchmarkEnabled)('замер физики', () => {
  it('100 × 100 м, 10 000 активных агентов, подставленное направление', () => {
    const scene = buildScene()
    const world = new PhysicsWorld({
      map: scene.map,
      count: AGENT_COUNT,
      parameters: {
        radiusM: scene.radiusM,
        maxSpeedMps: scene.maxSpeedMps,
        accelerationMps2: scene.accelerationMps2,
      },
      initialState: { x: scene.x, y: scene.y },
    })
    const navigation = {
      directionX: scene.directionX,
      directionY: scene.directionY,
    }
    for (let step = 0; step < WARMUP_STEPS; step += 1) {
      world.step({ dt: DT, navigation, active: scene.active })
    }

    const samples: number[] = []
    for (let step = 0; step < MEASURED_STEPS; step += 1) {
      const startedAt = performance.now()
      world.step({ dt: DT, navigation, active: scene.active })
      samples.push(performance.now() - startedAt)
    }

    const medianMs = median(samples)
    const result = {
      agents: AGENT_COUNT,
      boundsM: `${BOUNDS.width}x${BOUNDS.height}`,
      mapObstacles: scene.map.obstacles.length,
      dt: DT,
      warmupSteps: WARMUP_STEPS,
      measuredSteps: MEASURED_STEPS,
      medianStepMs: Number(medianMs.toFixed(3)),
      meanStepMs: Number(
        (samples.reduce((sum, value) => sum + value, 0) / samples.length).toFixed(
          3,
        ),
      ),
      minStepMs: Number(Math.min(...samples).toFixed(3)),
      maxStepMs: Number(Math.max(...samples).toFixed(3)),
      stepsPerSecondAtMedian: Number((1000 / medianMs).toFixed(1)),
      activeAgents: AGENT_COUNT,
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)

    expect(world.agentCount).toBe(AGENT_COUNT)
    expect(scene.active.every((value) => value === 1)).toBe(true)
    expect(medianMs).toBeGreaterThan(0)
  }, 300_000)
})
