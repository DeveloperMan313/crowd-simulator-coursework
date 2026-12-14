import { describe, expect, it } from 'vitest'
import type { MapEntity, MapObstacle } from '@/models/map'
import { checkPath } from '@/engine/geometry'
import { prepareNavigation } from '@/engine/navigation'
import {
  PhysicsWorld,
  sampleNavigationDirections,
  type PhysicsOptions,
} from './index'

const DT = 1 / 30

function makeMap(
  points: readonly (readonly [number, number])[],
  obstacles: readonly MapObstacle[] = [],
): MapEntity {
  return {
    id: 'integration-map',
    name: 'integration',
    bounds: { x: 0, y: 0, width: 18, height: 18 },
    obstacles: [...obstacles],
    points: points.map(([x, y], index) => ({
      id: `g${index}`,
      name: `g${index}`,
      position: { x, y },
      room: { capacity: 500, throughput: 2 },
    })),
  }
}

function simulate(
  map: MapEntity,
  startX: readonly number[],
  startY: readonly number[],
  goalIndices: readonly number[],
  options: PhysicsOptions = {},
  steps = 600,
): {
  readonly reached: number[]
  readonly maxDisplacement: number[]
  readonly blockedSteps: number
} {
  const count = startX.length
  const radiusM = new Float64Array(count).fill(0.2)
  const goalPointIds = goalIndices.map((goalIndex) => `g${goalIndex}`)
  const world = new PhysicsWorld({
    map,
    count,
    parameters: {
      radiusM,
      maxSpeedMps: new Float64Array(count).fill(1.5),
      accelerationMps2: new Float64Array(count).fill(1.5),
    },
    initialState: {
      x: Float64Array.from(startX),
      y: Float64Array.from(startY),
    },
    options,
  })
  const navigation = prepareNavigation({
    map,
    activeParticipants: [{ radiusM: 0.2 }],
    goalPointIds,
  })
  const directionX = new Float64Array(count)
  const directionY = new Float64Array(count)
  const active = new Uint8Array(count).fill(1)
  const reached: number[] = []
  const maxDisplacement = new Float64Array(count)
  let blockedSteps = 0

  for (let tick = 0; tick < steps && reached.length < count; tick += 1) {
    for (let index = 0; index < count; index += 1) {
      if (!active[index]) continue
      const goal = map.points[goalIndices[index]!]!.position
      if (
        Math.hypot(
          goal.x - world.state.x[index]!,
          goal.y - world.state.y[index]!,
        ) <= radiusM[index]!
      ) {
        active[index] = 0
        reached.push(index)
      }
    }
    if (reached.length === count) break
    sampleNavigationDirections(
      navigation,
      {
        count,
        x: world.state.x,
        y: world.state.y,
        radiusM,
        goalPointIds,
        active,
      },
      directionX,
      directionY,
    )
    const before = {
      x: Float64Array.from(world.state.x),
      y: Float64Array.from(world.state.y),
    }
    const next = world.step({
      dt: DT,
      active,
      navigation: { directionX, directionY },
    })
    for (let index = 0; index < count; index += 1) {
      maxDisplacement[index] = Math.max(
        maxDisplacement[index]!,
        Math.hypot(next.x[index]! - startX[index]!, next.y[index]! - startY[index]!),
      )
      if (
        !checkPath(
          map,
          { x: before.x[index]!, y: before.y[index]! },
          { x: next.x[index]!, y: next.y[index]! },
          radiusM[index]!,
        ).allowed
      ) {
        blockedSteps += 1
      }
    }
  }
  return {
    reached,
    maxDisplacement: Array.from(maxDisplacement),
    blockedSteps,
  }
}

describe('интеграция физики с реальной навигацией', () => {
  it('пара на 1,99 м с раздельными непересекающимися целями идёт при дефолтном separation', () => {
    const map = makeMap([
      [5.6, 5],
      [6.39, 5],
    ])
    const defaults = simulate(map, [5, 6.99], [5, 5], [0, 1])
    expect(defaults.reached).toHaveLength(2)
    expect(defaults.blockedSteps).toBe(0)

    const weaker = simulate(
      map,
      [5, 6.99],
      [5, 5],
      [0, 1],
      { separationWeight: 0.1 },
    )
    expect(weaker.reached).toHaveLength(2)
  })

  it('группы из квадратных формаций начинают движение к общим доступным дверям на дефолтных весах', () => {
    const centers: readonly (readonly [number, number])[] = [
      [5, 5],
      [9, 5],
      [13, 5],
    ]
    const half = 255 / 256
    const agents = centers.flatMap(([centerX, centerY], groupIndex) => [
      [centerX - half, centerY - half, groupIndex],
      [centerX - half, centerY + half, groupIndex],
      [centerX + half, centerY - half, groupIndex],
      [centerX + half, centerY + half, groupIndex],
    ])
    const result = simulate(
      makeMap(centers),
      agents.map((agent) => agent[0]!),
      agents.map((agent) => agent[1]!),
      agents.map((agent) => agent[2]!),
    )
    expect(Math.max(...result.maxDisplacement)).toBeGreaterThan(0.1)
    expect(result.blockedSteps).toBe(0)
  })

  it('малый диск после вытеснения соседом у стены возвращается в область общего поля и доходит до цели', () => {
    const map: MapEntity = {
      id: 'recovery-map',
      name: 'recovery',
      bounds: { x: 0, y: 0, width: 15, height: 15 },
      obstacles: [
        {
          id: 'w',
          name: 'w',
          closed: false,
          vertices: [
            { x: 5, y: 1 },
            { x: 5, y: 14 },
          ],
        },
      ],
      points: [
        {
          id: 'g',
          name: 'g',
          position: { x: 4.35, y: 12 },
          room: { capacity: 500, throughput: 2 },
        },
      ],
    }
    const radiusM = [0.2, 0.5]
    const navigation = prepareNavigation({
      map,
      activeParticipants: radiusM.map((radius) => ({ radiusM: radius })),
      goalPointIds: ['g'],
    })
    expect(navigation.sampleDirection('g', { x: 4.35, y: 5 }, 0.2).status).toBe(
      'ok',
    )
    // Точка в полосе у стены: общий радиус 0,5 м туда не проходит по геометрии,
    // но путь диска 0,2 м допустим; навигация должна вернуть направление
    // для фактического радиуса через штатный адаптер, без обходного поиска физики.
    const bandX = 4.65
    const bandY = 5.75
    expect(
      checkPath(
        map,
        { x: bandX, y: bandY },
        map.points[0]!.position,
        0.2,
      ).allowed,
    ).toBe(true)
    expect(
      checkPath(
        map,
        { x: bandX, y: bandY },
        map.points[0]!.position,
        0.5,
      ).allowed,
    ).toBe(false)
    const bandDirectionX = new Float64Array(1)
    const bandDirectionY = new Float64Array(1)
    expect(
      sampleNavigationDirections(
        navigation,
        {
          count: 1,
          x: [bandX],
          y: [bandY],
          radiusM: [0.2],
          goalPointIds: ['g'],
          active: [1],
        },
        bandDirectionX,
        bandDirectionY,
      ),
    ).toBe(1)
    expect(
      Math.hypot(bandDirectionX[0]!, bandDirectionY[0]!),
    ).toBeCloseTo(1, 12)

    const run = (startX: number, separationWeight: number) => {
      const world = new PhysicsWorld({
        map,
        count: 2,
        initialState: { x: [startX, 3.35], y: [5, 5] },
        parameters: {
          radiusM,
          maxSpeedMps: [1.5, 1.5],
          accelerationMps2: [1.5, 1.5],
        },
        options: { separationWeight },
      })
      const directionX = new Float64Array(2)
      const directionY = new Float64Array(2)
      const active = [1, 1]
      const goalPointIds = ['g', null]
      let ticks = 0
      for (
        ;
        ticks < 600 &&
        Math.hypot(
          world.state.x[0]! - 4.35,
          world.state.y[0]! - 12,
        ) > 0.2;
        ticks += 1
      ) {
        if (ticks === 30) active[1] = 0
        sampleNavigationDirections(
          navigation,
          {
            count: 2,
            x: world.state.x,
            y: world.state.y,
            radiusM,
            goalPointIds,
            active,
          },
          directionX,
          directionY,
        )
        world.step({
          dt: DT,
          navigation: { directionX, directionY },
          active,
        })
      }
      expect(
        checkPath(
          map,
          { x: world.state.x[0]!, y: world.state.y[0]! },
          map.points[0]!.position,
          0.2,
        ).allowed,
      ).toBe(true)
      return ticks < 600
    }

    expect(run(4.35, 1)).toBe(true)
    expect(run(4.49, 0.1)).toBe(true)
    // Контроль без соседа на той же траектории.
    const control = new PhysicsWorld({
      map,
      count: 1,
      initialState: { x: [4.35], y: [5] },
      parameters: {
        radiusM: [0.2],
        maxSpeedMps: [1.5],
        accelerationMps2: [1.5],
      },
    })
    const dx = new Float64Array(1)
    const dy = new Float64Array(1)
    let ticks = 0
    for (
      ;
      ticks < 600 &&
      Math.hypot(control.state.x[0]! - 4.35, control.state.y[0]! - 12) > 0.2;
      ticks += 1
    ) {
      sampleNavigationDirections(
        navigation,
        {
          count: 1,
          x: control.state.x,
          y: control.state.y,
          radiusM: [0.2],
          goalPointIds: ['g'],
          active: [1],
        },
        dx,
        dy,
      )
      control.step({
        dt: DT,
        navigation: { directionX: dx, directionY: dy },
      })
    }
    expect(ticks).toBeLessThan(600)
  })

  it('передаёт фактический радиус в NavigationSystem и различает достижение двери диском', () => {
    const map = makeMap([[6, 5]])
    const radiusM = [0.2, 0.05]
    const navigation = prepareNavigation({
      map,
      activeParticipants: radiusM.map((radius) => ({ radiusM: radius })),
      goalPointIds: ['g0'],
    })
    const directionX = new Float64Array(2)
    const directionY = new Float64Array(2)
    const sampled = sampleNavigationDirections(
      navigation,
      {
        count: 2,
        x: [5.9, 5.9],
        y: [5, 5],
        radiusM,
        goalPointIds: ['g0', 'g0'],
      },
      directionX,
      directionY,
    )
    expect(sampled).toBe(1)
    expect(directionX[0]).toBe(0)
    expect(directionX[1]).toBe(1)
    expect(
      navigation.sampleDirection('g0', { x: 5.9, y: 5 }, 0.2).atGoal,
    ).toBe(true)
    expect(
      navigation.sampleDirection('g0', { x: 5.9, y: 5 }, 0.05).atGoal,
    ).toBe(false)
  })
})
