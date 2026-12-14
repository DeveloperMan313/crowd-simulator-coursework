import { describe, expect, it } from 'vitest'
import type { MapEntity, MapObstacle } from '@/models/map'
import { checkPath, checkPosition } from '@/engine/geometry'
import { PreparedPhysicsGeometry } from './index'

function makeMap(obstacles: readonly MapObstacle[]): MapEntity {
  return {
    id: 'geometry-map',
    name: 'Physics geometry',
    bounds: { x: -10, y: 5, width: 30, height: 20 },
    obstacles: [...obstacles],
    points: [],
  }
}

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

describe('подготовленная геометрия физики', () => {
  it('совпадает с публичными проверками геометрии на точках и отрезках', () => {
    const map = makeMap([
      {
        id: 'wall',
        name: 'wall',
        closed: false,
        vertices: [
          { x: 0, y: 5 },
          { x: 0, y: 25 },
        ],
      },
      {
        id: 'block',
        name: 'block',
        closed: true,
        vertices: [
          { x: 5, y: 10 },
          { x: 11, y: 10 },
          { x: 11, y: 16 },
          { x: 5, y: 16 },
        ],
      },
      {
        id: 'diagonal',
        name: 'diagonal',
        closed: false,
        vertices: [
          { x: -7, y: 8 },
          { x: -2, y: 20 },
          { x: 3, y: 22 },
        ],
      },
    ])
    const geometry = new PreparedPhysicsGeometry(map)
    const random = createRandom(17)
    const radii = [0, 0.2, 0.35, 1]

    for (let sample = 0; sample < 220; sample += 1) {
      const point = {
        x: -13 + random() * 36,
        y: 2 + random() * 26,
      }
      for (const radius of radii) {
        expect(geometry.isPositionAllowed(point.x, point.y, radius)).toBe(
          checkPosition(map, point, radius).allowed,
        )
      }
    }

    for (let sample = 0; sample < 300; sample += 1) {
      const from = {
        x: -13 + random() * 36,
        y: 2 + random() * 26,
      }
      const to = {
        x: -13 + random() * 36,
        y: 2 + random() * 26,
      }
      for (const radius of radii) {
        expect(
          geometry.isPathAllowed(from.x, from.y, to.x, to.y, radius),
        ).toBe(checkPath(map, from, to, radius).allowed)
      }
    }
  })

  it('сверяет границу на координатах со смещением 10¹⁶ с публичной геометрией', () => {
    const offset = 1e16
    const map = makeMap([])
    map.bounds = { x: offset, y: 0, width: 11, height: 12 }
    const geometry = new PreparedPhysicsGeometry(map)
    const point = { x: offset + 8, y: 5 }
    expect(checkPosition(map, point, 1.5).allowed).toBe(true)
    expect(geometry.isPositionAllowed(point.x, point.y, 1.5)).toBe(true)

    const candidate = offset + 10
    const oracle = checkPosition(map, { x: candidate, y: 5 }, 1.5)
    expect(oracle.allowed).toBe(false)
    expect(geometry.isPositionAllowed(candidate, 5, 1.5)).toBe(false)

    for (const dx of [0, 1, 2, 4, 7, 8, 9, 10, 11, 12]) {
      for (const radius of [0, 0.2, 1.5, 3]) {
        expect(
          geometry.isPositionAllowed(offset + dx, 5, radius),
        ).toBe(checkPosition(map, { x: offset + dx, y: 5 }, radius).allowed)
      }
    }
    expect(
      geometry.isPathAllowed(offset + 8, 5, offset + 9, 5, 1.5),
    ).toBe(
      checkPath(
        map,
        { x: offset + 8, y: 5 },
        { x: offset + 9, y: 5 },
        1.5,
      ).allowed,
    )
  })

  it('блокирует касание диском стены, препятствия и границы', () => {
    const map = makeMap([
      {
        id: 'wall',
        name: 'wall',
        closed: false,
        vertices: [
          { x: 0, y: 5 },
          { x: 0, y: 25 },
        ],
      },
      {
        id: 'block',
        name: 'block',
        closed: true,
        vertices: [
          { x: 5, y: 10 },
          { x: 11, y: 10 },
          { x: 11, y: 16 },
          { x: 5, y: 16 },
        ],
      },
    ])
    const geometry = new PreparedPhysicsGeometry(map)

    expect(geometry.isPositionAllowed(-0.25, 15, 0.2)).toBe(true)
    expect(geometry.isPositionAllowed(-0.2, 15, 0.2)).toBe(false)
    expect(geometry.isPositionAllowed(8, 13, 0.2)).toBe(false)
    expect(geometry.isPositionAllowed(20, 25, 0.2)).toBe(false)
    // Свободная ось луча проходит рядом со стеной, но диск касается её боком.
    expect(geometry.isPathAllowed(0.1, 14, 0.1, 16, 0)).toBe(true)
    expect(geometry.isPathAllowed(0.1, 14, 0.1, 16, 0.2)).toBe(false)
    expect(geometry.isPathAllowed(-0.5, 15, 0.5, 15, 0.2)).toBe(false)
    expect(() => geometry.isPositionAllowed(0, 15, -1)).toThrow(RangeError)
    expect(() => geometry.isPathAllowed(0, 15, 1, 15, Number.NaN)).toThrow(
      RangeError,
    )
  })
})
