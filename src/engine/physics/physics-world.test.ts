import { describe, expect, it } from 'vitest'
import type { MapEntity, MapObstacle } from '@/models/map'
import { checkPosition } from '@/engine/geometry'
import {
  DEFAULT_PHYSICS_COLLISION_ITERATIONS,
  DEFAULT_PHYSICS_FOLLOW_WEIGHT,
  DEFAULT_PHYSICS_MAX_DEVIATION_DEG,
  DEFAULT_PHYSICS_NEIGHBOR_RADIUS_M,
  DEFAULT_PHYSICS_OVERLAP_TOLERANCE_M,
  DEFAULT_PHYSICS_SEPARATION_WEIGHT,
  PhysicsWorld,
  normalizePhysicsOptions,
  type PhysicsOptions,
  type PhysicsWorldInput,
} from './index'

interface AgentSpec {
  readonly x: number
  readonly y: number
  readonly vx?: number
  readonly vy?: number
  readonly radius?: number
  readonly maxSpeed?: number
  readonly acceleration?: number
}

function makeMap(obstacles: readonly MapObstacle[] = []): MapEntity {
  return {
    id: 'physics-map',
    name: 'Physics map',
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    obstacles: [...obstacles],
    points: [],
  }
}

function wall(
  id: string,
  x: number,
  y0: number,
  y1: number,
): MapObstacle {
  return {
    id,
    name: id,
    closed: false,
    vertices: [
      { x, y: y0 },
      { x, y: y1 },
    ],
  }
}

function createWorld(
  agents: readonly AgentSpec[],
  options: PhysicsOptions = {},
  map: MapEntity = makeMap(),
): PhysicsWorld {
  const count = agents.length
  const x = new Float64Array(count)
  const y = new Float64Array(count)
  const vx = new Float64Array(count)
  const vy = new Float64Array(count)
  const radiusM = new Float64Array(count)
  const maxSpeedMps = new Float64Array(count)
  const accelerationMps2 = new Float64Array(count)
  agents.forEach((agent, index) => {
    x[index] = agent.x
    y[index] = agent.y
    vx[index] = agent.vx ?? 0
    vy[index] = agent.vy ?? 0
    radiusM[index] = agent.radius ?? 0.2
    maxSpeedMps[index] = agent.maxSpeed ?? 1.5
    accelerationMps2[index] = agent.acceleration ?? 1.5
  })
  const input: PhysicsWorldInput = {
    map,
    count,
    parameters: { radiusM, maxSpeedMps, accelerationMps2 },
    initialState: { x, y, vx, vy },
    options,
  }
  return new PhysicsWorld(input)
}

function directionField(
  count: number,
  x: number,
  y: number,
): { directionX: Float64Array; directionY: Float64Array } {
  return {
    directionX: new Float64Array(count).fill(x),
    directionY: new Float64Array(count).fill(y),
  }
}

function stepWorld(
  world: PhysicsWorld,
  directionX: Float64Array,
  directionY: Float64Array,
  dt = 1 / 30,
  active?: ArrayLike<boolean | number> | null,
): void {
  world.step({
    dt,
    navigation: { directionX, directionY },
    active,
  })
}

function snapshot(world: PhysicsWorld): {
  x: number[]
  y: number[]
  vx: number[]
  vy: number[]
} {
  return {
    x: Array.from(world.state.x),
    y: Array.from(world.state.y),
    vx: Array.from(world.state.vx),
    vy: Array.from(world.state.vy),
  }
}

describe('параметры и валидация физики', () => {
  it('нормализует исходные параметры этапа 9', () => {
    const options = normalizePhysicsOptions()
    expect(options.neighborRadiusM).toBe(DEFAULT_PHYSICS_NEIGHBOR_RADIUS_M)
    expect(options.neighborRadiusM).toBe(2)
    expect(options.maxDeviationDeg).toBe(DEFAULT_PHYSICS_MAX_DEVIATION_DEG)
    expect(options.maxDeviationDeg).toBe(30)
    expect(options.maxDeviationRad).toBeCloseTo(Math.PI / 6, 12)
    expect(options.followWeight).toBe(DEFAULT_PHYSICS_FOLLOW_WEIGHT)
    expect(options.followWeight).toBe(1)
    expect(options.separationWeight).toBe(DEFAULT_PHYSICS_SEPARATION_WEIGHT)
    expect(options.separationWeight).toBe(1)
    expect(options.overlapToleranceM).toBe(DEFAULT_PHYSICS_OVERLAP_TOLERANCE_M)
    expect(options.overlapToleranceM).toBe(0.02)
    expect(options.collisionIterations).toBe(DEFAULT_PHYSICS_COLLISION_ITERATIONS)
    expect(options.collisionIterations).toBe(3)

    expect(() => normalizePhysicsOptions({ neighborRadiusM: 0 })).toThrow(RangeError)
    expect(() => normalizePhysicsOptions({ neighborRadiusM: Number.NaN })).toThrow(
      RangeError,
    )
    expect(() => normalizePhysicsOptions({ maxDeviationDeg: -1 })).toThrow(RangeError)
    expect(() => normalizePhysicsOptions({ maxDeviationDeg: 181 })).toThrow(RangeError)
    expect(() => normalizePhysicsOptions({ followWeight: -1 })).toThrow(RangeError)
    expect(() => normalizePhysicsOptions({ separationWeight: Number.NaN })).toThrow(
      RangeError,
    )
    expect(() => normalizePhysicsOptions({ overlapToleranceM: -0.1 })).toThrow(
      RangeError,
    )
    expect(() => normalizePhysicsOptions({ collisionIterations: 1.5 })).toThrow(
      RangeError,
    )
    expect(() => normalizePhysicsOptions({ collisionIterations: -1 })).toThrow(
      RangeError,
    )
    expect(() => normalizePhysicsOptions({ spatialCellSizeM: 0 })).toThrow(
      RangeError,
    )
  })

  it('проверяет входное состояние, параметры агентов, dt и массивы шага', () => {
    const world = createWorld([{ x: 5, y: 5 }])
    expect(world.agentCount).toBe(1)
    expect(world.maxRadiusM).toBe(0.2)

    expect(() =>
      createWorld([{ x: 5, y: 5, radius: -0.1 }]),
    ).toThrow(RangeError)
    expect(() =>
      createWorld([{ x: 5, y: 5, maxSpeed: Number.NaN }]),
    ).toThrow(RangeError)
    expect(() =>
      createWorld([{ x: 5, y: 5, acceleration: -1 }]),
    ).toThrow(RangeError)
    expect(() =>
      new PhysicsWorld({
        map: makeMap(),
        count: 1,
        parameters: {
          radiusM: [0.2],
          maxSpeedMps: [1.5],
          accelerationMps2: [1.5],
        },
        initialState: { x: [Number.NaN], y: [5] },
      }),
    ).toThrow(RangeError)

    const nav = directionField(1, 1, 0)
    expect(() =>
      world.step({ dt: 0, navigation: nav }),
    ).toThrow(RangeError)
    expect(() =>
      world.step({ dt: -1 / 30, navigation: nav }),
    ).toThrow(RangeError)
    expect(() =>
      world.step({ dt: Number.POSITIVE_INFINITY, navigation: nav }),
    ).toThrow(RangeError)
    expect(() =>
      world.step({
        dt: 1 / 30,
        navigation: {
          directionX: new Float64Array(0),
          directionY: new Float64Array(1),
        },
      }),
    ).toThrow(RangeError)
    expect(() =>
      world.step({
        dt: 1 / 30,
        navigation: nav,
        active: new Uint8Array(0),
      }),
    ).toThrow(RangeError)
  })
})

describe('кинематика и ускорение', () => {
  it('интегрирует фиксированный dt в секундах и ограничивает прирост ускорением', () => {
    const world = createWorld(
      [{ x: 10, y: 10, maxSpeed: 2, acceleration: 6 }],
      { separationWeight: 0 },
    )
    const nav = directionField(1, 1, 0)
    stepWorld(world, nav.directionX, nav.directionY, 0.1)
    expect(world.state.vx[0]).toBeCloseTo(0.6, 12)
    expect(world.state.vy[0]).toBe(0)
    expect(world.state.x[0]).toBeCloseTo(10.06, 12)
    expect(world.state.y[0]).toBe(10)

    stepWorld(world, nav.directionX, nav.directionY, 0.1)
    expect(world.state.vx[0]).toBeCloseTo(1.2, 12)
    expect(world.state.x[0]).toBeCloseTo(10.18, 12)

    const halfDtWorld = createWorld(
      [{ x: 10, y: 10, maxSpeed: 2, acceleration: 6 }],
      { separationWeight: 0 },
    )
    stepWorld(halfDtWorld, nav.directionX, nav.directionY, 0.05)
    expect(halfDtWorld.state.vx[0]).toBeCloseTo(0.3, 12)
    expect(halfDtWorld.state.x[0]).toBeCloseTo(10.015, 12)
  })

  it('одиночный агент разгоняется к собственной максимальной скорости', () => {
    const maxSpeed = 1.5
    const acceleration = 1.5
    const dt = 1 / 30
    const world = createWorld(
      [{ x: 10, y: 10, maxSpeed, acceleration }],
      { separationWeight: 0 },
    )
    const nav = directionField(1, 1, 0)
    let previousSpeed = 0
    for (let step = 0; step < 60; step += 1) {
      stepWorld(world, nav.directionX, nav.directionY, dt)
      const speed = Math.hypot(world.state.vx[0]!, world.state.vy[0]!)
      expect(speed).toBeLessThanOrEqual(maxSpeed + 1e-12)
      expect(speed - previousSpeed).toBeLessThanOrEqual(
        acceleration * dt + 1e-12,
      )
      expect(speed).toBeGreaterThanOrEqual(previousSpeed - 1e-12)
      previousSpeed = speed
    }
    expect(previousSpeed).toBeCloseTo(maxSpeed, 9)
    expect(world.state.vx[0]).toBeCloseTo(maxSpeed, 9)
    expect(world.state.vy[0]).toBeCloseTo(0, 12)
  })

  it('при резкой смене желаемого движения скорость меняется не больше чем на a·dt', () => {
    const acceleration = 1.5
    const dt = 1 / 30
    const world = createWorld(
      [{ x: 10, y: 10, vx: 1.5, vy: 0, maxSpeed: 1.5, acceleration }],
      { separationWeight: 0 },
    )
    const nav = directionField(1, 0, -1)
    stepWorld(world, nav.directionX, nav.directionY, dt)
    const deltaSpeed = Math.hypot(
      world.state.vx[0]! - 1.5,
      world.state.vy[0]! - 0,
    )
    expect(deltaSpeed).toBeCloseTo(acceleration * dt, 12)
    expect(Math.hypot(world.state.vx[0]!, world.state.vy[0]!)).toBeLessThanOrEqual(
      1.5 + 1e-12,
    )
    expect(world.state.vx[0]).toBeGreaterThan(0)
    expect(world.state.vy[0]).toBeLessThan(0)
  })

  it('учитывает настраиваемый вес следования', () => {
    const world = createWorld(
      [{ x: 10, y: 10, maxSpeed: 1.5, acceleration: 1000 }],
      { followWeight: 0.5, separationWeight: 0 },
    )
    const nav = directionField(1, 1, 0)
    stepWorld(world, nav.directionX, nav.directionY, 0.01)
    expect(world.state.vx[0]).toBeCloseTo(0.75, 10)
  })
})

describe('Boids, направление и группы', () => {
  it('учитывает подходящего соседа другой группы и за стеной через SpatialHashGrid', () => {
    const map = makeMap([wall('barrier', 5.25, 0, 20)])
    const world = createWorld(
      [
        {
          x: 5,
          y: 10,
          radius: 0.2,
          maxSpeed: 1.5,
          acceleration: 1000,
        },
        {
          x: 5.75,
          y: 10,
          vx: 0.8,
          vy: 0,
          radius: 0.35,
          maxSpeed: 2.2,
          acceleration: 0,
        },
      ],
      { separationWeight: 0 },
      map,
    )
    const nav = directionField(2, 1, 0)
    stepWorld(world, nav.directionX, nav.directionY, 0.02)
    expect(world.state.vy[0]).toBeCloseTo(0, 12)
    expect(world.state.vx[0]).toBeCloseTo(0.8, 10)

    const control = createWorld(
      [
        {
          x: 5,
          y: 10,
          radius: 0.2,
          maxSpeed: 1.5,
          acceleration: 1000,
        },
      ],
      { separationWeight: 0 },
      map,
    )
    const controlNav = directionField(1, 1, 0)
    stepWorld(control, controlNav.directionX, controlNav.directionY, 0.02)
    expect(control.state.vx[0]).toBeCloseTo(1.5, 10)
  })

  it('строго сравнивает угол: 29,9999999999995° включается, ровно 30° и больше исключаются', () => {
    const alignmentSpeed = (
      rotationDeg: number,
      deviationDeg: number,
      maxDeviationDeg = 30,
    ): number => {
      const rotationRad = (rotationDeg * Math.PI) / 180
      const deviationRad = (deviationDeg * Math.PI) / 180
      const navX = Math.cos(rotationRad)
      const navY = Math.sin(rotationRad)
      const neighborRad = rotationRad + deviationRad
      const world = createWorld(
        [
          {
            x: 5,
            y: 5,
            radius: 0.2,
            maxSpeed: 1.5,
            acceleration: 1000,
          },
          {
            x: 6,
            y: 5,
            vx: Math.cos(neighborRad),
            vy: Math.sin(neighborRad),
            radius: 0.2,
            maxSpeed: 1.5,
            acceleration: 0,
          },
        ],
        { separationWeight: 0, maxDeviationDeg },
      )
      const nav = {
        directionX: new Float64Array([navX, navX]),
        directionY: new Float64Array([navY, navY]),
      }
      stepWorld(world, nav.directionX, nav.directionY, 0.01)
      return Math.hypot(world.state.vx[0]!, world.state.vy[0]!)
    }

    const rotations = [0, 17, 45, 123, 211, 359]
    const within = [29.99, 30 - 1e-10, 30 - 5e-13]
    const outside = [30, 30 + 5e-13, 30.01]
    for (const rotation of rotations) {
      for (const sign of [1, -1]) {
        for (const angle of within) {
          expect(
            alignmentSpeed(rotation, sign * angle),
            `rotation=${rotation} sign=${sign} angle=${angle}`,
          ).toBeCloseTo(1, 9)
        }
        for (const angle of outside) {
          expect(
            alignmentSpeed(rotation, sign * angle),
            `rotation=${rotation} sign=${sign} angle=${angle}`,
          ).toBeCloseTo(1.5, 9)
        }
      }
    }

    const configuredLimits = [10, 45, 90, 180]
    for (const limit of configuredLimits) {
      for (const rotation of [0, 33, 145]) {
        for (const sign of [1, -1]) {
          expect(
            alignmentSpeed(rotation, sign * (limit - 5e-13), limit),
            `limit=${limit} rotation=${rotation} sign=${sign} inside`,
          ).toBeCloseTo(1, 9)
          expect(
            alignmentSpeed(rotation, sign * limit, limit),
            `limit=${limit} rotation=${rotation} sign=${sign} boundary`,
          ).toBeCloseTo(1.5, 9)
        }
      }
    }
    // При пределе 0° строго меньше 0° невозможно даже для совпадающих направлений.
    expect(alignmentSpeed(0, 0, 0)).toBeCloseTo(1.5, 9)
  })

  it('усредняет скорость и направление подходящих соседей, неподвижный сосед не ломает согласование', () => {
    const world = createWorld(
      [
        {
          x: 5,
          y: 5,
          radius: 0.2,
          maxSpeed: 2,
          acceleration: 1000,
        },
        {
          x: 6,
          y: 5,
          vx: 1,
          vy: 0,
          radius: 0.2,
          maxSpeed: 2,
          acceleration: 0,
        },
        {
          x: 5,
          y: 6,
          vx: 0,
          vy: 2,
          radius: 0.2,
          maxSpeed: 2,
          acceleration: 0,
        },
        {
          x: 4.2,
          y: 5,
          vx: 0,
          vy: 0,
          radius: 0.2,
          maxSpeed: 2,
          acceleration: 0,
        },
      ],
      { separationWeight: 0 },
    )
    // Направление соседа 2 отклоняется от +x на 90° и не участвует;
    // неподвижный сосед 3 тоже не участвует и не даёт деления на ноль.
    const nav = directionField(4, 1, 0)
    stepWorld(world, nav.directionX, nav.directionY, 0.01)
    expect(world.state.vx[0]).toBeCloseTo(1, 10)
    expect(world.state.vy[0]).toBeCloseTo(0, 10)
    expect(Number.isFinite(world.state.vx[0])).toBe(true)
    expect(Number.isFinite(world.state.vy[0])).toBe(true)
  })
})

describe('separation и разрешение пересечений', () => {
  it('разводит соседей, обрабатывает совпадающие центры и настраиваемые веса', () => {
    const pairWorld = createWorld(
      [
        { x: 5, y: 5, maxSpeed: 1, acceleration: 1000 },
        { x: 5.8, y: 5, maxSpeed: 1, acceleration: 1000 },
      ],
      { separationWeight: 1, followWeight: 1 },
    )
    const noNav = directionField(2, 0, 0)
    stepWorld(pairWorld, noNav.directionX, noNav.directionY, 0.01)
    // d = 0.8 м, falloff = 1 − 0.8/2 = 0.6; сила сохраняет величину и затухание.
    expect(pairWorld.state.vx[0]).toBeCloseTo(-0.6, 9)
    expect(pairWorld.state.vx[1]).toBeCloseTo(0.6, 9)

    const weakWorld = createWorld(
      [
        { x: 5, y: 5, maxSpeed: 1, acceleration: 1000 },
        { x: 6.9, y: 5, maxSpeed: 1, acceleration: 1000 },
      ],
      { separationWeight: 1, followWeight: 0 },
    )
    stepWorld(weakWorld, noNav.directionX, noNav.directionY, 0.01)
    // На расстоянии 1.9 м falloff = 0.05, а не полная единичная сила.
    expect(weakWorld.state.vx[0]).toBeCloseTo(-0.05, 9)
    expect(weakWorld.state.vx[1]).toBeCloseTo(0.05, 9)

    const coincidentWorld = createWorld(
      [
        { x: 5, y: 5, maxSpeed: 1, acceleration: 1000 },
        { x: 5, y: 5, maxSpeed: 1, acceleration: 1000 },
      ],
      { separationWeight: 1, followWeight: 0 },
    )
    stepWorld(
      coincidentWorld,
      noNav.directionX,
      noNav.directionY,
      0.01,
    )
    const vx0 = coincidentWorld.state.vx[0]!
    const vy0 = coincidentWorld.state.vy[0]!
    expect(Math.hypot(vx0, vy0)).toBeCloseTo(1, 9)
    expect(coincidentWorld.state.vx[1]).toBeCloseTo(-vx0, 12)
    expect(coincidentWorld.state.vy[1]).toBeCloseTo(-vy0, 12)
    // Совпадающие центры расходятся детерминированно в 2D, а не по оси X.
    expect(Math.abs(vx0)).toBeGreaterThan(0.1)
    expect(Math.abs(vy0)).toBeGreaterThan(0.1)

    const repeatedWorld = createWorld(
      [
        { x: 5, y: 5, maxSpeed: 1, acceleration: 1000 },
        { x: 5, y: 5, maxSpeed: 1, acceleration: 1000 },
      ],
      { separationWeight: 1, followWeight: 0 },
    )
    stepWorld(
      repeatedWorld,
      noNav.directionX,
      noNav.directionY,
      0.01,
    )
    expect(snapshot(repeatedWorld)).toEqual(snapshot(coincidentWorld))

    const noSeparationWorld = createWorld(
      [
        { x: 5, y: 5, maxSpeed: 1, acceleration: 1000 },
        { x: 5.8, y: 5, maxSpeed: 1, acceleration: 1000 },
      ],
      { separationWeight: 0, followWeight: 1 },
    )
    const nav = directionField(2, 1, 0)
    stepWorld(noSeparationWorld, nav.directionX, nav.directionY, 0.01)
    expect(noSeparationWorld.state.vx[0]).toBeCloseTo(1, 9)
    expect(noSeparationWorld.state.vx[1]).toBeCloseTo(1, 9)
  })

  it('допускает малый нахлёст в пределах допуска и разрешает больший за итерации', () => {
    const allowedWorld = createWorld(
      [
        { x: 5, y: 5, maxSpeed: 0, acceleration: 0 },
        { x: 5.39, y: 5, maxSpeed: 0, acceleration: 0 },
      ],
      { separationWeight: 0, overlapToleranceM: 0.02 },
    )
    const noNav = directionField(2, 0, 0)
    stepWorld(allowedWorld, noNav.directionX, noNav.directionY, 0.1)
    expect(allowedWorld.state.x[0]).toBe(5)
    expect(allowedWorld.state.x[1]).toBe(5.39)

    const resolvedWorld = createWorld(
      [
        { x: 5, y: 5, maxSpeed: 0, acceleration: 0 },
        { x: 5.37, y: 5, maxSpeed: 0, acceleration: 0 },
      ],
      { separationWeight: 0, overlapToleranceM: 0.02 },
    )
    stepWorld(resolvedWorld, noNav.directionX, noNav.directionY, 0.1)
    const distance = resolvedWorld.state.x[1]! - resolvedWorld.state.x[0]!
    expect(distance).toBeCloseTo(0.38, 10)
    expect(resolvedWorld.state.x[0]).toBeCloseTo(4.995, 10)
    expect(resolvedWorld.state.x[1]).toBeCloseTo(5.375, 10)
    expect(resolvedWorld.state.vx[0]).toBe(0)
    expect(resolvedWorld.state.vx[1]).toBe(0)
  })

  it('детерминированно разводит совпадающие центры даже при нулевых скоростях', () => {
    const agents = [
      { x: 5, y: 5, maxSpeed: 0, acceleration: 0 },
      { x: 5, y: 5, maxSpeed: 0, acceleration: 0 },
    ]
    const first = createWorld(agents, {
      separationWeight: 0,
      overlapToleranceM: 0.02,
    })
    const second = createWorld(agents, {
      separationWeight: 0,
      overlapToleranceM: 0.02,
    })
    const noNav1 = directionField(2, 0, 0)
    const noNav2 = directionField(2, 0, 0)
    stepWorld(first, noNav1.directionX, noNav1.directionY, 0.1)
    stepWorld(second, noNav2.directionX, noNav2.directionY, 0.1)
    const firstState = snapshot(first)
    expect(firstState).toEqual(snapshot(second))
    expect(firstState.x[0]! + firstState.x[1]!).toBeCloseTo(10, 10)
    expect(firstState.y[0]! + firstState.y[1]!).toBeCloseTo(10, 10)
    const deltaX = firstState.x[1]! - firstState.x[0]!
    const deltaY = firstState.y[1]! - firstState.y[0]!
    expect(Math.hypot(deltaX, deltaY)).toBeCloseTo(0.38, 10)
    // Направление коррекции в 2D и антисимметрично для пары.
    expect(Math.abs(deltaX)).toBeGreaterThan(0.1)
    expect(Math.abs(deltaY)).toBeGreaterThan(0.1)
    expect(firstState.vx[0]).toBe(0)
    expect(firstState.vx[1]).toBe(0)
    expect(firstState.vy[0]).toBe(0)
    expect(firstState.vy[1]).toBe(0)
  })

  it('не пропускает коррекцию пересечений сквозь стену и оставляет допустимый остаточный нахлёст', () => {
    const map = makeMap([wall('barrier', 5, 0, 20)])
    const world = createWorld(
      [
        { x: 4.79, y: 5, radius: 0.2, maxSpeed: 0, acceleration: 0 },
        { x: 4.54, y: 5, radius: 0.2, maxSpeed: 0, acceleration: 0 },
      ],
      {
        separationWeight: 0,
        overlapToleranceM: 0.02,
        collisionIterations: 3,
      },
      map,
    )
    const noNav = directionField(2, 0, 0)
    stepWorld(world, noNav.directionX, noNav.directionY, 0.1)
    expect(world.state.x[0]).toBeCloseTo(4.79, 12)
    expect(world.state.x[1]).toBeLessThan(4.54)
    expect(world.state.x[0]).toBeLessThan(5)
    expect(world.state.x[1]).toBeLessThan(5)
    expect(
      checkPosition(map, { x: world.state.x[0]!, y: world.state.y[0]! }, 0.2)
        .allowed,
    ).toBe(true)
    expect(
      checkPosition(map, { x: world.state.x[1]!, y: world.state.y[1]! }, 0.2)
        .allowed,
    ).toBe(true)
    const residualDistance = world.state.x[0]! - world.state.x[1]!
    expect(residualDistance).toBeGreaterThan(0.35)
    expect(residualDistance).toBeLessThan(0.38)
  })
})

describe('одновременность, стены, границы и помещения', () => {
  it('не читает частично обновлённое состояние соседей и публикует второй буфер', () => {
    const world = createWorld(
      [
        {
          x: 5,
          y: 5,
          vx: 0.5,
          vy: 0,
          radius: 0.1,
          maxSpeed: 2,
          acceleration: 1000,
        },
        {
          x: 6,
          y: 5,
          vx: 1.5,
          vy: 0,
          radius: 0.1,
          maxSpeed: 2,
          acceleration: 1000,
        },
      ],
      { separationWeight: 0, followWeight: 1 },
    )
    const beforeView = world.state
    const beforeVx = Array.from(beforeView.vx)
    const beforeX = Array.from(beforeView.x)
    const nav = directionField(2, 1, 0)
    stepWorld(world, nav.directionX, nav.directionY, 0.01)
    expect(Array.from(beforeView.vx)).toEqual(beforeVx)
    expect(Array.from(beforeView.x)).toEqual(beforeX)
    expect(world.state.vx).not.toBe(beforeView.vx)
    // Агент 0 видит предыдущую скорость 1.5, агент 1 — предыдущую 0.5.
    expect(world.state.vx[0]).toBeCloseTo(1.5, 10)
    expect(world.state.vx[1]).toBeCloseTo(0.5, 10)
    expect(world.state.x[0]).toBeCloseTo(5.015, 10)
    expect(world.state.x[1]).toBeCloseTo(6.005, 10)
  })

  it('не пропускает агента сквозь тонкую стену и границу даже при большом шаге', () => {
    const map = makeMap([wall('barrier', 5, 0, 20)])
    const wallWorld = createWorld(
      [
        {
          x: 4.5,
          y: 10,
          vx: 10,
          vy: 0,
          radius: 0.2,
          maxSpeed: 10,
          acceleration: 0,
        },
      ],
      { separationWeight: 0 },
      map,
    )
    const noNav = directionField(1, 0, 0)
    stepWorld(wallWorld, noNav.directionX, noNav.directionY, 1)
    expect(wallWorld.state.x[0]).toBeCloseTo(4.5, 12)
    expect(wallWorld.state.y[0]).toBeCloseTo(10, 12)
    expect(wallWorld.state.vx[0]).toBe(0)
    expect(
      checkPosition(
        map,
        { x: wallWorld.state.x[0]!, y: wallWorld.state.y[0]! },
        0.2,
      ).allowed,
    ).toBe(true)

    const boundaryWorld = createWorld(
      [
        {
          x: 99.5,
          y: 50,
          vx: 10,
          vy: 0,
          radius: 0.2,
          maxSpeed: 10,
          acceleration: 0,
        },
      ],
      { separationWeight: 0 },
    )
    stepWorld(boundaryWorld, noNav.directionX, noNav.directionY, 1)
    expect(boundaryWorld.state.x[0]).toBeCloseTo(99.5, 12)
    expect(boundaryWorld.state.vx[0]).toBe(0)
    expect(
      checkPosition(
        makeMap(),
        { x: boundaryWorld.state.x[0]!, y: boundaryWorld.state.y[0]! },
        0.2,
      ).allowed,
    ).toBe(true)
  })

  it('скользит вдоль стены по разрешённой оси при заблокированной диагонали', () => {
    const map = makeMap([wall('barrier', 5, 0, 20)])
    const world = createWorld(
      [
        {
          x: 4.7,
          y: 5,
          vx: 2,
          vy: 2,
          radius: 0.2,
          maxSpeed: 3,
          acceleration: 0,
        },
      ],
      { separationWeight: 0 },
      map,
    )
    const noNav = directionField(1, 0, 0)
    stepWorld(world, noNav.directionX, noNav.directionY, 0.5)
    expect(world.state.x[0]).toBeCloseTo(4.7, 12)
    expect(world.state.y[0]).toBeCloseTo(6, 12)
    expect(world.state.vx[0]).toBeCloseTo(0, 12)
    expect(world.state.vy[0]).toBeCloseTo(2, 12)
    expect(
      checkPosition(
        map,
        { x: world.state.x[0]!, y: world.state.y[0]! },
        0.2,
      ).allowed,
    ).toBe(true)
  })

  it('исключает агентов в помещениях из соседей, движения и коллизий', () => {
    const world = createWorld(
      [
        {
          x: 5,
          y: 5,
          radius: 0.2,
          maxSpeed: 1.5,
          acceleration: 1000,
        },
        {
          x: 5.1,
          y: 5,
          vx: 0.5,
          vy: 0,
          radius: 0.2,
          maxSpeed: 1.5,
          acceleration: 1000,
        },
      ],
      { separationWeight: 0 },
    )
    const nav = directionField(2, 1, 0)
    const active = new Uint8Array([1, 0])
    stepWorld(world, nav.directionX, nav.directionY, 0.01, active)
    expect(world.state.x[1]).toBeCloseTo(5.1, 12)
    expect(world.state.y[1]).toBeCloseTo(5, 12)
    expect(world.state.vx[1]).toBeCloseTo(0.5, 12)
    expect(world.state.vy[1]).toBe(0)
    // Неактивный сосед не влияет на скорость (было бы 0.5) и не сталкивается.
    expect(world.state.vx[0]).toBeCloseTo(1.5, 10)
    expect(world.state.x[0]).toBeCloseTo(5.015, 10)
  })
})

describe('точечное размещение агента', () => {
  it('меняет только выбранный слот, обнуляет скорость и не трогает остальных', () => {
    const world = createWorld(
      [
        { x: 5, y: 5, vx: 1, vy: -0.5, radius: 0.2 },
        { x: 20, y: 20, vx: 0.7, vy: 0.3, radius: 0.2 },
      ],
      { separationWeight: 0 },
    )
    const state = world.state
    const xRef = state.x
    const yRef = state.y
    const vxRef = state.vx
    const vyRef = state.vy
    const otherBefore = {
      x: state.x[0]!,
      y: state.y[0]!,
      vx: state.vx[0]!,
      vy: state.vy[0]!,
    }

    world.placeAgent(1, 8.5, 9.25)

    expect(world.state).toBe(state)
    expect(world.state.x).toBe(xRef)
    expect(world.state.y).toBe(yRef)
    expect(world.state.vx).toBe(vxRef)
    expect(world.state.vy).toBe(vyRef)
    expect(world.state.x[1]).toBe(8.5)
    expect(world.state.y[1]).toBe(9.25)
    expect(world.state.vx[1]).toBe(0)
    expect(world.state.vy[1]).toBe(0)
    expect({
      x: world.state.x[0]!,
      y: world.state.y[0]!,
      vx: world.state.vx[0]!,
      vy: world.state.vy[0]!,
    }).toEqual(otherBefore)
  })

  it('делает размещённого агента видимым соседям на следующем шаге', () => {
    const map = makeMap()
    const world = createWorld(
      [
        { x: 5, y: 5, radius: 0.2, maxSpeed: 1, acceleration: 1000 },
        { x: 20, y: 20, radius: 0.2, maxSpeed: 1, acceleration: 1000 },
        { x: 30, y: 30, vx: 0.4, radius: 0.2, maxSpeed: 1, acceleration: 1000 },
      ],
      { followWeight: 0, separationWeight: 1 },
      map,
    )
    world.placeAgent(1, 5.5, 5)
    const state = world.state
    const farBefore = {
      x: state.x[2]!,
      y: state.y[2]!,
      vx: state.vx[2]!,
      vy: state.vy[2]!,
    }
    const noNav = directionField(3, 0, 0)
    const active = [1, 1, 0]
    stepWorld(world, noNav.directionX, noNav.directionY, 0.01, active)

    // Сосед слева отталкивается от размещённого стационарного агента.
    expect(world.state.vx[0]).toBeCloseTo(-0.75, 9)
    expect(world.state.vx[1]).toBeCloseTo(0.75, 9)
    expect({
      x: world.state.x[2]!,
      y: world.state.y[2]!,
      vx: world.state.vx[2]!,
      vy: world.state.vy[2]!,
    }).toEqual(farBefore)
  })

  it('проверяет индекс, координаты и допустимость точки размещения', () => {
    const map = makeMap([wall('barrier', 5, 0, 20)])
    const world = createWorld(
      [
        { x: 4, y: 5, vx: 0.2, vy: 0.1, radius: 0.2 },
        { x: 10, y: 10, vx: 0.3, vy: 0.2, radius: 0.2 },
      ],
      {},
      map,
    )
    const before = snapshot(world)
    expect(() => world.placeAgent(-1, 4, 5)).toThrow(RangeError)
    expect(() => world.placeAgent(2, 4, 5)).toThrow(RangeError)
    expect(() => world.placeAgent(0.5, 4, 5)).toThrow(RangeError)
    expect(() => world.placeAgent(0, Number.NaN, 5)).toThrow(RangeError)
    expect(() => world.placeAgent(0, 4, Number.POSITIVE_INFINITY)).toThrow(
      RangeError,
    )
    expect(() => world.placeAgent(0, -1, 5)).toThrow(RangeError)
    expect(() => world.placeAgent(0, 5, 5)).toThrow(RangeError)
    expect(snapshot(world)).toEqual(before)
  })
})

describe('детерминизм и сброс', () => {
  it('даёт побитово одинаковый результат при одинаковых входах и позволяет сбросить состояние', () => {
    const agents: AgentSpec[] = [
      { x: 10, y: 10, vx: 0.4, vy: 0.1, radius: 0.2, maxSpeed: 1.5, acceleration: 2 },
      { x: 10.3, y: 10.1, vx: 0.1, vy: -0.2, radius: 0.3, maxSpeed: 1.2, acceleration: 1.5 },
      { x: 11.2, y: 10.4, vx: -0.3, vy: 0.2, radius: 0.22, maxSpeed: 1.8, acceleration: 3 },
      { x: 10.1, y: 9.7, vx: 0.2, vy: 0.3, radius: 0.25, maxSpeed: 1.4, acceleration: 2 },
    ]
    const options: PhysicsOptions = {
      neighborRadiusM: 2,
      maxDeviationDeg: 30,
      followWeight: 1,
      separationWeight: 0.7,
      overlapToleranceM: 0.02,
      collisionIterations: 3,
    }
    const first = createWorld(agents, options)
    const second = createWorld(agents, options)
    const nav = directionField(4, 1, 0.25)
    const dt = 1 / 30
    const initial = snapshot(first)

    for (let step = 0; step < 20; step += 1) {
      stepWorld(first, nav.directionX, nav.directionY, dt)
      stepWorld(second, nav.directionX, nav.directionY, dt)
      expect(snapshot(first)).toEqual(snapshot(second))
    }

    first.reset({
      x: Float64Array.from(agents.map((agent) => agent.x)),
      y: Float64Array.from(agents.map((agent) => agent.y)),
      vx: Float64Array.from(agents.map((agent) => agent.vx ?? 0)),
      vy: Float64Array.from(agents.map((agent) => agent.vy ?? 0)),
    })
    expect(snapshot(first)).toEqual(initial)
    expect(() => first.reset({ x: [1], y: [1] })).toThrow(RangeError)
  })
})
