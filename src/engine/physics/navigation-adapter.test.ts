import { describe, expect, it } from 'vitest'
import type { NavigationSystem } from '@/engine/navigation'
import {
  sampleNavigationDirections,
  type PhysicsNavigationDirectionSample,
  type PhysicsNavigationSource,
} from './index'

interface Call {
  readonly goalPointId: string
  readonly x: number
  readonly y: number
  readonly radiusM: number
}

function acceptNavigationSystem(system: NavigationSystem): PhysicsNavigationSource {
  return system
}

describe('адаптер направлений навигации', () => {
  it('структурно совместим с NavigationSystem', () => {
    expect(typeof acceptNavigationSystem).toBe('function')
  })

  it('передаёт цели, координаты и фактический радиус, нормализует направления', () => {
    const calls: Call[] = []
    const responses = new Map<string, PhysicsNavigationDirectionSample>([
      ['door-a', { status: 'ok', direction: { x: 3, y: 4 } }],
      ['unreachable', { status: 'unreachable', direction: { x: 1, y: 0 } }],
      ['at-goal', { status: 'ok', direction: { x: 1, y: 0 }, atGoal: true }],
      ['zero', { status: 'ok', direction: { x: 0, y: 0 } }],
      ['bad', { status: 'ok', direction: { x: Number.NaN, y: 1 } }],
    ])
    const source: PhysicsNavigationSource = {
      sampleDirection(goalPointId, position, radiusM) {
        calls.push({
          goalPointId,
          x: position.x,
          y: position.y,
          radiusM,
        })
        return responses.get(goalPointId) ?? {
          status: 'ok',
          direction: { x: 0, y: 1 },
        }
      },
    }
    const count = 7
    const x = new Float64Array([1, 2, 3, 4, 5, 6, 7])
    const y = new Float64Array([10, 20, 30, 40, 50, 60, 70])
    const radiusM = new Float64Array([0.22, 0.3, 0.21, 0.25, 0.35, 0.2, 0.24])
    const goals = [
      'door-a',
      null,
      'unreachable',
      'at-goal',
      'zero',
      'bad',
      'plain',
    ]
    const active = new Uint8Array([1, 1, 1, 0, 1, 1, 1])
    const outX = new Float64Array(count).fill(9)
    const outY = new Float64Array(count).fill(9)

    const sampled = sampleNavigationDirections(
      source,
      { count, x, y, radiusM, goalPointIds: goals, active },
      outX,
      outY,
    )

    expect(sampled).toBe(2)
    expect(Array.from(outX)).toEqual([0.6, 0, 0, 0, 0, 0, 0])
    expect(Array.from(outY)).toEqual([0.8, 0, 0, 0, 0, 0, 1])
    expect(calls).toEqual([
      { goalPointId: 'door-a', x: 1, y: 10, radiusM: 0.22 },
      { goalPointId: 'unreachable', x: 3, y: 30, radiusM: 0.21 },
      { goalPointId: 'zero', x: 5, y: 50, radiusM: 0.35 },
      { goalPointId: 'bad', x: 6, y: 60, radiusM: 0.2 },
      { goalPointId: 'plain', x: 7, y: 70, radiusM: 0.24 },
    ])
  })

  it('поддерживает функцию выбора цели и пропускает неактивных с нечисловым радиусом', () => {
    const source: PhysicsNavigationSource = {
      sampleDirection(_goal, _position, radiusM) {
        return { status: 'ok', direction: { x: radiusM, y: 0 } }
      },
    }
    const count = 3
    const x = new Float64Array([1, 2, 3])
    const y = new Float64Array([1, 2, 3])
    const radiusM = new Float64Array([0.25, Number.NaN, 0.1])
    const active = [true, false, true]
    const outX = new Float64Array(count)
    const outY = new Float64Array(count)

    const sampled = sampleNavigationDirections(
      source,
      {
        count,
        x,
        y,
        radiusM,
        goalPointIds: (index) => `goal-${index}`,
        active,
      },
      outX,
      outY,
    )

    expect(sampled).toBe(2)
    expect(Array.from(outX)).toEqual([1, 0, 1])
    expect(Array.from(outY)).toEqual([0, 0, 0])
  })

  it('проверяет аргументы адаптера', () => {
    const source: PhysicsNavigationSource = {
      sampleDirection() {
        return { status: 'ok', direction: { x: 1, y: 0 } }
      },
    }
    const x = new Float64Array([0])
    const y = new Float64Array([0])
    const radius = new Float64Array([0.2])
    const out = new Float64Array(1)
    const goals = ['goal']

    expect(() =>
      sampleNavigationDirections(
        source,
        { count: -1, x, y, radiusM: radius, goalPointIds: goals },
        out,
        out,
      ),
    ).toThrow(RangeError)
    expect(() =>
      sampleNavigationDirections(
        source,
        { count: 2, x, y, radiusM: radius, goalPointIds: goals },
        out,
        out,
      ),
    ).toThrow(RangeError)
    expect(() =>
      sampleNavigationDirections(
        source,
        { count: 1, x, y, radiusM: radius, goalPointIds: goals },
        new Float64Array(0),
        out,
      ),
    ).toThrow(RangeError)
    expect(() =>
      sampleNavigationDirections(
        source,
        {
          count: 1,
          x,
          y,
          radiusM: new Float64Array([-0.1]),
          goalPointIds: goals,
        },
        out,
        out,
      ),
    ).toThrow(RangeError)
    expect(() =>
      sampleNavigationDirections(
        source,
        {
          count: 1,
          x,
          y,
          radiusM: radius,
          goalPointIds: goals,
          active: new Uint8Array(0),
        },
        out,
        out,
      ),
    ).toThrow(RangeError)
  })
})
