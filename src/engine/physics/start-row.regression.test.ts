import { describe, expect, it } from 'vitest'
import type { MapEntity } from '@/models/map'
import { createSimulationLaunchSnapshot, SimulationRun } from '@/engine/core'
import { checkPosition } from '@/engine/geometry'
import { PhysicsWorld } from './index'

const DT = 1 / 30
const MAX_SPEED_MPS = 1.4
const STEP_OVERLAP_TOLERANCE_M = 0.02

const rowMap: MapEntity = {
  id: 'row-map',
  name: 'Стартовый ряд',
  bounds: { x: 0, y: 0, width: 60, height: 24 },
  obstacles: [
    {
      id: 'upper-left',
      name: 'upper-left',
      closed: true,
      vertices: [
        { x: 0, y: 1 },
        { x: 18, y: 1 },
        { x: 18, y: 8 },
        { x: 25, y: 8 },
        { x: 25, y: 16 },
        { x: 0, y: 16 },
      ],
    },
  ],
  points: [
    {
      id: 'start',
      name: 'Старт',
      position: { x: 56, y: 16 },
      room: { capacity: 500, throughput: 2 },
    },
    {
      id: 'target',
      name: 'Цель',
      position: { x: 56, y: 20 },
      room: { capacity: 500, throughput: 2 },
    },
  ],
}

function rowRadii(count = 25): Float64Array {
  return Float64Array.from({ length: count }, (_, index) => {
    if (count === 1) return 0.3
    if (index === 0) return 0.34
    if (index === 18 || index === count - 1) return 0.2
    return 0.2 + ((index * 13) % 16) * 0.01
  })
}

function createRowWorld(
  count = 25,
  start = { x: 56, y: 16 },
  startAt: readonly number[] = [],
): {
  readonly world: PhysicsWorld
  readonly radiusM: Float64Array
} {
  const radiusM = rowRadii(count)
  const x = Float64Array.from({ length: count }, (_, index) => startAt[index] ?? start.x)
  const y = Float64Array.from({ length: count }, (_, index) => startAt[count + index] ?? start.y)
  const world = new PhysicsWorld({
    map: rowMap,
    count,
    parameters: {
      radiusM,
      maxSpeedMps: new Float64Array(count).fill(MAX_SPEED_MPS),
      accelerationMps2: new Float64Array(count).fill(2),
    },
    initialState: { x, y },
  })
  return { world, radiusM }
}

function stepRow(world: PhysicsWorld, count: number, steps: number): void {
  const directionX = new Float64Array(count)
  const directionY = new Float64Array(count)
  for (let step = 0; step < steps; step += 1) {
    world.step({ dt: DT, navigation: { directionX, directionY } })
  }
}

function rowStats(world: PhysicsWorld, radiusM: Float64Array): {
  readonly spanX: number
  readonly spanY: number
  readonly maxOverlap: number
  readonly maxSpeed: number
  readonly centroid: { x: number; y: number }
} {
  const state = world.state
  const count = world.agentCount
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let sumX = 0
  let sumY = 0
  let maxOverlap = -Infinity
  let maxSpeed = 0
  for (let index = 0; index < count; index += 1) {
    const x = state.x[index]!
    const y = state.y[index]!
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
    sumX += x
    sumY += y
    maxSpeed = Math.max(
      maxSpeed,
      Math.hypot(state.vx[index]!, state.vy[index]!),
    )
    expect(
      checkPosition(rowMap, { x, y }, radiusM[index]!).allowed,
    ).toBe(true)
  }
  for (let first = 0; first < count; first += 1) {
    for (let second = first + 1; second < count; second += 1) {
      const distance = Math.hypot(
        state.x[second]! - state.x[first]!,
        state.y[second]! - state.y[first]!,
      )
      maxOverlap = Math.max(
        maxOverlap,
        radiusM[first]! + radiusM[second]! - distance,
      )
    }
  }
  return {
    spanX: maxX - minX,
    spanY: maxY - minY,
    maxOverlap,
    maxSpeed,
    centroid: { x: sumX / count, y: sumY / count },
  }
}

function snapshot(world: PhysicsWorld): {
  readonly x: number[]
  readonly y: number[]
  readonly vx: number[]
  readonly vy: number[]
} {
  return {
    x: Array.from(world.state.x),
    y: Array.from(world.state.y),
    vx: Array.from(world.state.vx),
    vy: Array.from(world.state.vy),
  }
}

describe('стартовое совпадение без целей', () => {
  it('25 ожидающих распределяются в 2D компактно и без наложений у стены', () => {
    const first = createRowWorld()
    const second = createRowWorld()
    stepRow(first.world, 25, 30 * 30)
    stepRow(second.world, 25, 30 * 30)
    expect(snapshot(first.world)).toEqual(snapshot(second.world))
    stepRow(first.world, 25, 90 * 30)
    stepRow(second.world, 25, 90 * 30)
    expect(snapshot(first.world)).toEqual(snapshot(second.world))
    // После 120 с конфигурация уже покоится; проверяем длительное ожидание.
    stepRow(first.world, 25, (1800 - 120) * 30)

    const stats = rowStats(first.world, first.radiusM)
    expect(stats.spanX).toBeGreaterThan(3)
    expect(stats.spanY).toBeGreaterThan(3)
    // Ряд больше не растягивается на десятки метров по одной оси и не
    // разъезжается по всей карте.
    expect(stats.spanX).toBeLessThan(15)
    expect(stats.spanY).toBeLessThan(15)
    expect(Math.max(stats.spanX / stats.spanY, stats.spanY / stats.spanX)).toBeLessThan(2)
    expect(stats.maxOverlap).toBeLessThanOrEqual(STEP_OVERLAP_TOLERANCE_M + 1e-9)
    expect(stats.maxSpeed).toBeLessThanOrEqual(MAX_SPEED_MPS + 1e-9)
    expect(
      Math.hypot(stats.centroid.x - 56, stats.centroid.y - 16),
    ).toBeLessThan(2.5)
  }, 30_000)

  it('пара с совпадающими центрами расходится антисимметрично в 2D без дрейфа', () => {
    const first = createRowWorld(2, { x: 56, y: 16 }, [56, 56, 16, 16])
    const second = createRowWorld(2, { x: 56, y: 16 }, [56, 56, 16, 16])
    stepRow(first.world, 2, 60)
    stepRow(second.world, 2, 60)
    expect(snapshot(first.world)).toEqual(snapshot(second.world))

    const state = first.world.state
    const deltaX = state.x[1]! - state.x[0]!
    const deltaY = state.y[1]! - state.y[0]!
    expect(Math.abs(deltaX)).toBeGreaterThan(0.1)
    expect(Math.abs(deltaY)).toBeGreaterThan(0.1)
    expect(state.x[0]! + state.x[1]!).toBeCloseTo(112, 9)
    expect(state.y[0]! + state.y[1]!).toBeCloseTo(32, 9)
    expect(state.vx[0]).toBeCloseTo(-state.vx[1]!, 12)
    expect(state.vy[0]).toBeCloseTo(-state.vy[1]!, 12)
    expect(
      rowStats(first.world, first.radiusM).maxOverlap,
    ).toBeLessThanOrEqual(STEP_OVERLAP_TOLERANCE_M + 1e-9)
  })
})

describe('точный сценарий ожидания у стены после назначения цели', () => {
  it('ожидающая группа получает цель, идёт к ней и остаётся в допустимых точках', () => {
    const start = {
      id: 'start',
      name: 'Старт',
      position: { x: 56, y: 16 },
      room: { capacity: 500, throughput: 2 },
    }
    const target = {
      id: 'target',
      name: 'Цель',
      position: { x: 56, y: 20 },
      room: { capacity: 500, throughput: 2 },
    }
    const radiusM = rowRadii()
    const launch = createSimulationLaunchSnapshot({
      map: {
        id: 'map',
        name: 'Контроль',
        bounds: rowMap.bounds,
        obstacles: rowMap.obstacles,
        points: [start, target],
      },
      groups: [
        {
          id: 'group',
          name: 'Группа',
          members: Array.from({ length: 25 }, (_, index) => ({
            id: `agent-${index}`,
            fullName: `Испытуемый ${index}`,
            radiusM: radiusM[index]!,
            maxSpeedMps: MAX_SPEED_MPS,
            accelerationMps2: 2,
          })),
        },
      ],
      schedule: {
        id: 'schedule',
        name: 'Расписание',
        mapId: 'map',
        experiment: {
          start: '2026-12-14T10:00',
          end: '2026-12-14T11:02',
        },
        groupBindings: [{ groupId: 'group', count: 25, startPointId: 'start' }],
        records: [
          {
            id: 'record',
            groupId: 'group',
            destinationPointId: 'target',
            interval: { start: '10:05', end: '10:06' },
            rule: { kind: 'daily' },
          },
        ],
        settings: { pathTimeMargin: 1.2 },
      },
      settings: { separationWeight: 1 },
      recordingIntervalSeconds: 30,
    })
    expect(launch.ok).toBe(true)
    if (!launch.ok) return
    const run = new SimulationRun(launch.snapshot)
    for (const _ of run.prepare()) {
      // Синхронная подготовка до начального снимка.
    }
    run.selectAgent('agent-0')
    const initial = run.captureStateSnapshot()
    expect(initial.state.x.every((value) => value === 56)).toBe(true)
    expect(initial.state.y.every((value) => value === 16)).toBe(true)
    expect(initial.goalPointIds.every((goal) => goal === null)).toBe(true)

    let firstGoalSnapshot: ReturnType<SimulationRun['captureStateSnapshot']> | null = null
    for (let step = 1; step <= 12000; step += 1) {
      const state = run.step()
      if (state.goalPointIds.some((goal) => goal !== null)) {
        firstGoalSnapshot = run.captureStateSnapshot()
        break
      }
      if (step === 3600) {
        const waiting = run.captureStateSnapshot()
        let maxX = -Infinity
        let minX = Infinity
        let maxY = -Infinity
        let minY = Infinity
        for (let index = 0; index < 25; index += 1) {
          const x = waiting.state.x[index]!
          const y = waiting.state.y[index]!
          minX = Math.min(minX, x)
          maxX = Math.max(maxX, x)
          minY = Math.min(minY, y)
          maxY = Math.max(maxY, y)
          expect(
            checkPosition(rowMap, { x, y }, radiusM[index]!).allowed,
          ).toBe(true)
        }
        expect(maxX - minX).toBeGreaterThan(3)
        expect(maxY - minY).toBeGreaterThan(3)
        expect(maxX - minX).toBeLessThan(15)
        expect(maxY - minY).toBeLessThan(15)
      }
    }
    expect(firstGoalSnapshot).not.toBeNull()
    if (!firstGoalSnapshot) return
    expect(firstGoalSnapshot.goalPointIds.every((goal) => goal === 'target')).toBe(true)
    expect(firstGoalSnapshot.unreachableCount).toBe(0)
    expect(firstGoalSnapshot.selectedAgent?.status).toBe('moving')
    expect(firstGoalSnapshot.selectedAgent?.route?.status).toBe('ok')
    expect(firstGoalSnapshot.step).toBeGreaterThanOrEqual(
      Math.ceil((300 - (4 / MAX_SPEED_MPS) * 1.2) * 30),
    )
    expect(firstGoalSnapshot.step).toBeLessThanOrEqual(
      Math.ceil((300 - (4 / MAX_SPEED_MPS) * 1.2) * 30) + 2,
    )

    const initialDistance = Math.hypot(
      firstGoalSnapshot.selectedAgent!.position.x - 56,
      firstGoalSnapshot.selectedAgent!.position.y - 20,
    )
    for (let step = 0; step < 300; step += 1) run.step()
    const moving = run.captureStateSnapshot()
    const finalDistance = Math.hypot(
      moving.selectedAgent!.position.x - 56,
      moving.selectedAgent!.position.y - 20,
    )
    expect(finalDistance).toBeLessThan(initialDistance - 2)
    for (let index = 0; index < 25; index += 1) {
      const x = moving.state.x[index]!
      const y = moving.state.y[index]!
      expect(checkPosition(rowMap, { x, y }, radiusM[index]!).allowed).toBe(true)
      expect(
        Math.hypot(moving.state.vx[index]!, moving.state.vy[index]!),
      ).toBeLessThanOrEqual(MAX_SPEED_MPS + 1e-9)
    }
  })
})
