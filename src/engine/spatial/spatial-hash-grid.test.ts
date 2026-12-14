import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SPATIAL_CELL_SIZE_M,
  SpatialHashGrid,
  type SpatialActiveMask,
  type SpatialNeighborVisitor,
} from './index'

interface Neighbor {
  readonly index: number
  readonly deltaX: number
  readonly deltaY: number
  readonly distanceSquared: number
}

function collectCircle(
  grid: SpatialHashGrid,
  x: number,
  y: number,
  radiusM: number,
): Neighbor[] {
  const neighbors: Neighbor[] = []
  grid.forEachInCircle(x, y, radiusM, (index, deltaX, deltaY, distanceSquared) => {
    neighbors.push({ index, deltaX, deltaY, distanceSquared })
  })
  return neighbors
}

function collectNeighbors(
  grid: SpatialHashGrid,
  agentIndex: number,
  radiusM: number,
): Neighbor[] {
  const neighbors: Neighbor[] = []
  grid.forEachNeighbors(agentIndex, radiusM, (index, deltaX, deltaY, distanceSquared) => {
    neighbors.push({ index, deltaX, deltaY, distanceSquared })
  })
  return neighbors
}

function bruteCircle(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  active: SpatialActiveMask | null | undefined,
  count: number,
  x: number,
  y: number,
  radiusM: number,
  excludedIndex = -1,
): Neighbor[] {
  const radiusSquared = radiusM * radiusM
  const neighbors: Neighbor[] = []
  for (let index = 0; index < count; index += 1) {
    if (index === excludedIndex) continue
    if (active && !active[index]) continue
    const px = xs[index]!
    const py = ys[index]!
    const deltaX = px - x
    const deltaY = py - y
    const distanceSquared = deltaX * deltaX + deltaY * deltaY
    if (distanceSquared <= radiusSquared) {
      neighbors.push({ index, deltaX, deltaY, distanceSquared })
    }
  }
  return neighbors
}

function expectSameNeighbors(actual: Neighbor[], expected: Neighbor[]): void {
  const uniqueIndices = new Set(actual.map((neighbor) => neighbor.index))
  expect(uniqueIndices.size).toBe(actual.length)
  const sortedActual = [...actual].sort((left, right) => left.index - right.index)
  const sortedExpected = [...expected].sort((left, right) => left.index - right.index)
  expect(sortedActual.map((neighbor) => neighbor.index)).toEqual(
    sortedExpected.map((neighbor) => neighbor.index),
  )
  for (let position = 0; position < sortedActual.length; position += 1) {
    const left = sortedActual[position]!
    const right = sortedExpected[position]!
    expect(left.deltaX).toBeCloseTo(right.deltaX, 10)
    expect(left.deltaY).toBeCloseTo(right.deltaY, 10)
    expect(left.distanceSquared).toBeCloseTo(right.distanceSquared, 10)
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

describe('SpatialHashGrid: построение и границы', () => {
  it('по умолчанию берёт ячейку 2 м и поддерживает смещённые границы', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -12, y: 7, width: 8, height: 6 },
    })
    expect(DEFAULT_SPATIAL_CELL_SIZE_M).toBe(2)
    expect(grid.cellSizeM).toBe(2)
    expect(grid.columns).toBe(4)
    expect(grid.rows).toBe(3)
    expect(grid.cellCount).toBe(12)
    expect(grid.agentCount).toBe(0)
    expect(grid.activeAgentCount).toBe(0)

    expect(() =>
      new SpatialHashGrid({ bounds: { x: 0, y: 0, width: 0, height: 2 } }),
    ).toThrow(RangeError)
    expect(() =>
      new SpatialHashGrid({
        bounds: { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 2 },
      }),
    ).toThrow(RangeError)
    expect(
      () =>
        new SpatialHashGrid({
          bounds: { x: 0, y: 0, width: 10, height: 10 },
          cellSizeM: 0,
        }),
    ).toThrow(RangeError)
    expect(
      () =>
        new SpatialHashGrid({
          bounds: { x: 0, y: 0, width: 10, height: 10 },
          cellSizeM: Number.NaN,
        }),
    ).toThrow(RangeError)
    expect(
      () =>
        new SpatialHashGrid({
          bounds: { x: 0, y: 0, width: 100, height: 100 },
          cellSizeM: 1e-9,
        }),
    ).toThrow(RangeError)
  })

  it('относит точки на границах ячеек к следующей ячейке и прижимает крайние', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -10, y: -5, width: 8, height: 6 },
      cellSizeM: 2,
    })
    // Столбцы: [-10,-8), [-8,-6), [-6,-4), [-4,-2]; строки: [-5,-3), [-3,-1), [-1,1].
    expect(grid.cellIndexAt(-10, -5)).toBe(0)
    expect(grid.cellIndexAt(-8, -5)).toBe(1)
    expect(grid.cellIndexAt(-8 - 1e-9, -5)).toBe(0)
    expect(grid.cellIndexAt(-6, -1)).toBe(2 * 4 + 2)
    expect(grid.cellIndexAt(-2, 1)).toBe(2 * 4 + 3)
    expect(grid.cellIndexAt(-2 - 1e-9, 1 - 1e-9)).toBe(2 * 4 + 3)
    // Вне границ — ближайшая крайняя ячейка.
    expect(grid.cellIndexAt(-11, -6)).toBe(0)
    expect(grid.cellIndexAt(0, 2)).toBe(2 * 4 + 3)
    expect(() => grid.cellIndexAt(Number.NaN, 0)).toThrow(RangeError)
  })

  it('находит соседей через границу ячейки без пропусков и дублей', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -10, y: -10, width: 20, height: 20 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([0, 1.9, -0.1, 0, 0.2, 1.99])
    const ys = new Float64Array([0, 0, 0, 0, 0.1, 0])
    grid.rebuild(xs.length, xs, ys)
    expect(grid.activeAgentCount).toBe(6)

    // Агент 0 в ячейке [0,2)x[0,2); соседи по разные стороны сетки и на границе.
    const neighbors = collectNeighbors(grid, 0, 2.5)
    expectSameNeighbors(
      neighbors,
      bruteCircle(xs, ys, undefined, xs.length, 0, 0, 2.5, 0),
    )
    expect(neighbors.map((neighbor) => neighbor.index)).not.toContain(0)
  })
})

describe('SpatialHashGrid: точный круг и фильтрация', () => {
  it('проверяет точное расстояние, а не охватывающий квадрат', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: 0, y: 0, width: 20, height: 20 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([3, 2.9, 3.000001, 0, 1])
    const ys = new Float64Array([4, 2.9, 4, 5, 0])
    grid.rebuild(xs.length, xs, ys)

    // (3, 4) и (0, 5) ровно на радиусе 5 — включаются; (3.000001, 4) — нет.
    const exact = collectCircle(grid, 0, 0, 5)
    expect(exact.map((neighbor) => neighbor.index).sort()).toEqual([0, 1, 3, 4])
    const point = exact.find((neighbor) => neighbor.index === 0)!
    expect(point.distanceSquared).toBe(25)

    // Угол квадрата (2.9, 2.9) дальше радиуса 3 и не включается.
    const corner = collectCircle(grid, 0, 0, 3)
    expect(corner.map((neighbor) => neighbor.index).sort()).toEqual([4])
  })

  it('исключает самого агента и неактивных, возвращает всех подходящих соседей', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      cellSizeM: 1,
    })
    const xs = new Float64Array([1, 1, 1.5, 2.2, 1, 9])
    const ys = new Float64Array([1, 1, 1.5, 1, 1.1, 9])
    const active = new Uint8Array([1, 1, 1, 0, 1, 1])
    grid.rebuild(xs.length, xs, ys, active)
    expect(grid.activeAgentCount).toBe(5)

    // Два совпадающих агента (0 и 1) — оба в результате, но без дублей.
    const neighbors = collectNeighbors(grid, 0, 1)
    expect(neighbors.map((neighbor) => neighbor.index).sort()).toEqual([1, 2, 4])
    expect(neighbors.filter((neighbor) => neighbor.index === 1)).toHaveLength(1)
    expect(neighbors.map((neighbor) => neighbor.index)).not.toContain(3)
    expect(neighbors.map((neighbor) => neighbor.index)).not.toContain(0)
    expectSameNeighbors(
      neighbors,
      bruteCircle(xs, ys, active, xs.length, 1, 1, 1, 0),
    )

    // Неактивный агент не участвует и в качестве запрашивающего.
    expect(collectNeighbors(grid, 3, 10)).toEqual([])
    // Произвольный запрос вокруг точки не исключает ни одного индекса.
    const allNearOne = collectCircle(grid, 1, 1, 1)
    expect(allNearOne.map((neighbor) => neighbor.index).sort()).toEqual([0, 1, 2, 4])
  })

  it('поддерживает разные радиусы Boids и коллизий на одной сетке', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: 0, y: 0, width: 20, height: 20 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([5, 6.5, 5.2, 5 + 2, 5 - 0.1])
    const ys = new Float64Array([5, 5, 5, 5, 5])
    grid.rebuild(xs.length, xs, ys)

    const boids = collectNeighbors(grid, 0, 2)
    expect(boids.map((neighbor) => neighbor.index).sort()).toEqual([1, 2, 3, 4])
    const collisions = collectNeighbors(grid, 0, 0.35)
    expect(collisions.map((neighbor) => neighbor.index).sort()).toEqual([2, 4])
    // Ровно 2 м включается.
    expect(boids.some((neighbor) => neighbor.index === 3)).toBe(true)
  })

  it('останавливает обход по false и считает посещённых', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([1, 1.1, 1.2, 1.3])
    const ys = new Float64Array([1, 1, 1, 1])
    grid.rebuild(xs.length, xs, ys)
    const visited: number[] = []
    const visitor: SpatialNeighborVisitor = (index) => {
      visited.push(index)
      return visited.length < 2
    }
    const count = grid.forEachInCircle(1, 1, 1, visitor)
    expect(count).toBe(2)
    expect(visited).toHaveLength(2)
    expect(visited[0]).toBe(0)
    expect(visited[1]).toBe(1)
  })

  it('при нулевом радиусе находит только совпадающие координаты', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([1, 1, 1.000001])
    const ys = new Float64Array([1, 1, 1])
    grid.rebuild(xs.length, xs, ys)
    const center = collectCircle(grid, 1, 1, 0)
    expect(center.map((neighbor) => neighbor.index).sort()).toEqual([0, 1])
    expect(collectNeighbors(grid, 0, 0).map((neighbor) => neighbor.index)).toEqual([1])
  })

  it('включает точную двоичную границу круга на смещённой карте для обоих API', () => {
    const u = (2 ** 29 + 6) / 2 ** 31
    const centerX = -1
    const centerY = 1
    const radius = 5 * u
    const pointX = centerX + 3 * u
    const pointY = centerY + 4 * u
    const grid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 0.625,
    })
    const xs = new Float64Array([centerX, pointX, pointX, pointX])
    const ys = new Float64Array([
      centerY,
      pointY,
      pointY - 2 ** -30,
      pointY + 2 ** -30,
    ])
    grid.rebuild(xs.length, xs, ys)

    const circle = collectCircle(grid, centerX, centerY, radius)
    expect(circle.map((neighbor) => neighbor.index).sort()).toEqual([0, 1, 2])
    const neighbors = collectNeighbors(grid, 0, radius)
    expect(neighbors.map((neighbor) => neighbor.index).sort()).toEqual([1, 2])
  })

  it('не включает точку непосредственно снаружи круга радиуса 2 м', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([-1, 1, 1])
    const ys = new Float64Array([1, 1, 1 + 2 ** -26])
    grid.rebuild(xs.length, xs, ys)

    const circle = collectCircle(grid, -1, 1, 2)
    expect(circle.map((neighbor) => neighbor.index).sort()).toEqual([0, 1])
    const neighbors = collectNeighbors(grid, 0, 2)
    expect(neighbors.map((neighbor) => neighbor.index).sort()).toEqual([1])
  })

  it('при нулевом радиусе отличает совпадение от смещения 1e-200 в той же ячейке', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([0, 0, 1e-200])
    const ys = new Float64Array([0, 0, 0])
    grid.rebuild(xs.length, xs, ys)

    const circle = collectCircle(grid, 0, 0, 0)
    expect(circle.map((neighbor) => neighbor.index).sort()).toEqual([0, 1])
    const neighbors = collectNeighbors(grid, 0, 0)
    expect(neighbors.map((neighbor) => neighbor.index).sort()).toEqual([1])
  })
})

describe('SpatialHashGrid: сверка с полным перебором', () => {
  it('совпадает с перебором на случайных малых сценах со смещёнными границами', () => {
    const bounds = { x: -37.5, y: 12.25, width: 30, height: 24 }
    const radii = [0.15, 0.75, 2, 5.5]
    for (let seed = 1; seed <= 4; seed += 1) {
      const random = createRandom(seed * 9973)
      const count = 55
      const xs = new Float64Array(count)
      const ys = new Float64Array(count)
      const active = new Uint8Array(count)
      for (let index = 0; index < count; index += 1) {
        xs[index] = bounds.x + random() * bounds.width
        ys[index] = bounds.y + random() * bounds.height
        // Каждый седьмой неактивен; координаты неактивных могут быть любыми.
        active[index] = index % 7 === 0 ? 0 : 1
        if (active[index] === 0) {
          xs[index] = Number.NaN
          ys[index] = 0
        }
      }
      const grid = new SpatialHashGrid({ bounds, cellSizeM: seed % 2 === 0 ? 1 : 2.5 })
      grid.rebuild(count, xs, ys, active)
      expect(grid.activeAgentCount).toBe(
        Array.from(active).filter((value) => value === 1).length,
      )

      for (let index = 0; index < count; index += 1) {
        if (active[index] === 0) {
          expect(collectNeighbors(grid, index, 2)).toEqual([])
          continue
        }
        for (const radius of radii) {
          const actual = collectNeighbors(grid, index, radius)
          const expected = bruteCircle(
            xs,
            ys,
            active,
            count,
            xs[index]!,
            ys[index]!,
            radius,
            index,
          )
          expectSameNeighbors(actual, expected)
        }
      }

      for (const radius of [0.4, 2, 4]) {
        const queryX = bounds.x - 1 + random() * (bounds.width + 2)
        const queryY = bounds.y - 1 + random() * (bounds.height + 2)
        const actual = collectCircle(grid, queryX, queryY, radius)
        const expected = bruteCircle(
          xs,
          ys,
          active,
          count,
          queryX,
          queryY,
          radius,
        )
        expectSameNeighbors(actual, expected)
      }
    }
  }, 15_000)
})

describe('SpatialHashGrid: перестроение и ошибки', () => {
  it('перестраивается на шаге, сохраняет снимок и детерминированный порядок', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([1, 1.5, 5, 5.2])
    const ys = new Float64Array([1, 1, 5, 5])
    const active = new Uint8Array([1, 1, 1, 1])
    grid.rebuild(4, xs, ys, active)

    const firstPass = collectCircle(grid, 1.2, 1.2, 2)
    expect(firstPass.map((neighbor) => neighbor.index)).toEqual([0, 1])
    const secondPass = collectCircle(grid, 1.2, 1.2, 2)
    expect(secondPass).toEqual(firstPass)

    // Изменение входных массивов без перестроения не меняет снимок индекса.
    xs[0] = 8
    ys[0] = 8
    expect(collectCircle(grid, 1.2, 1.2, 2).map((neighbor) => neighbor.index)).toEqual([
      0, 1,
    ])

    // После перестроения старые связи исчезают, неактивные исключаются.
    active[1] = 0
    xs[2] = 8
    ys[2] = 8
    const xsAdded = new Float64Array([8, 1.5, 8, 8.2, 8.1])
    const ysAdded = new Float64Array([8, 1, 8, 8, 8])
    const activeBoolean = [true, false, true, true, true]
    grid.rebuild(xsAdded.length, xsAdded, ysAdded, activeBoolean)
    expect(grid.agentCount).toBe(5)
    expect(grid.activeAgentCount).toBe(4)
    expect(collectCircle(grid, 1.2, 1.2, 2)).toEqual([])
    expect(collectCircle(grid, 8.1, 8.05, 1.5).map((neighbor) => neighbor.index).sort()).toEqual([
      0, 2, 3, 4,
    ])

    // Уменьшение числа слотов отбрасывает агентов за пределами count.
    grid.rebuild(1, xsAdded, ysAdded, activeBoolean)
    expect(grid.agentCount).toBe(1)
    expect(grid.activeAgentCount).toBe(1)
    expect(collectCircle(grid, 8, 8, 5).map((neighbor) => neighbor.index)).toEqual([0])
    expect(() => collectNeighbors(grid, 1, 1)).toThrow(RangeError)

    // Повторное перестроение тех же данных даёт тот же порядок обхода.
    grid.rebuild(5, xsAdded, ysAdded, activeBoolean)
    const firstOrder = collectCircle(grid, 8.1, 8.05, 1.5)
    grid.rebuild(5, xsAdded, ysAdded, activeBoolean)
    const secondOrder = collectCircle(grid, 8.1, 8.05, 1.5)
    expect(secondOrder).toEqual(firstOrder)
    expect(firstOrder.map((neighbor) => neighbor.index)).toEqual([0, 2, 3, 4])
  })

  it('сохраняет предыдущий снимок после неудачного перестроения', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([1, 2])
    const ys = new Float64Array([1, 1])
    grid.rebuild(xs.length, xs, ys)
    const before = collectCircle(grid, 0, 0, 20)
    expect(before.map((neighbor) => neighbor.index)).toEqual([0, 1])
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)

    expect(() =>
      grid.rebuild(2, new Float64Array([5, Number.NaN]), ys),
    ).toThrow(RangeError)
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 0, 0, 20)).toEqual(before)
    expect(collectNeighbors(grid, 0, 20).map((neighbor) => neighbor.index)).toEqual([1])

    // Неудачное перестроение с уменьшением count тоже не публикует частичный снимок.
    expect(() =>
      grid.rebuild(1, new Float64Array([Number.NaN]), ys),
    ).toThrow(RangeError)
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 0, 0, 20)).toEqual(before)

    // Следующее успешное перестроение снова меняет снимок.
    grid.rebuild(2, new Float64Array([5, 6]), ys)
    expect(collectCircle(grid, 0, 0, 2)).toEqual([])
    expect(collectCircle(grid, 5, 1, 2).map((neighbor) => neighbor.index)).toEqual([
      0,
      1,
    ])
  })

  it('сохраняет снимок при исключении ArrayLike в середине первого чтения и затем перестраивается', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    const initialX = new Float64Array([1, 2])
    const initialY = new Float64Array([1, 1])
    grid.rebuild(initialX.length, initialX, initialY)
    const beforeCircle = collectCircle(grid, 0, 0, 20)
    const beforeNeighbors = collectNeighbors(grid, 0, 20)

    const coordinateError = new RangeError('coordinate read failed')
    let xReads = 0
    const failingX: ArrayLike<number> = {
      length: 3,
      0: 5,
      2: 7,
      get 1(): number {
        xReads += 1
        throw coordinateError
      },
    }
    let caught: unknown
    try {
      grid.rebuild(3, failingX, [1, 1, 1])
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(coordinateError)
    expect(xReads).toBe(1)
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 0, 0, 20)).toEqual(beforeCircle)
    expect(collectNeighbors(grid, 0, 20)).toEqual(beforeNeighbors)

    let yReads = 0
    const failingY: ArrayLike<number> = {
      length: 3,
      0: 1,
      2: 1,
      get 1(): number {
        yReads += 1
        throw coordinateError
      },
    }
    caught = undefined
    try {
      grid.rebuild(3, [5, 6, 7], failingY)
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(coordinateError)
    expect(yReads).toBe(1)
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 0, 0, 20)).toEqual(beforeCircle)
    expect(collectNeighbors(grid, 0, 20)).toEqual(beforeNeighbors)

    const maskError = new RangeError('mask read failed')
    let maskReads = 0
    const failingMask: SpatialActiveMask = {
      length: 3,
      0: 1,
      2: 1,
      get 1(): boolean | number {
        maskReads += 1
        throw maskError
      },
    }
    caught = undefined
    try {
      grid.rebuild(3, [5, 6, 7], [1, 1, 1], failingMask)
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(maskError)
    expect(maskReads).toBe(1)
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 0, 0, 20)).toEqual(beforeCircle)
    expect(collectNeighbors(grid, 0, 20)).toEqual(beforeNeighbors)

    // Рост count за ёмкость с ошибкой в конце чтения тоже не публикует снимок.
    let growthReads = 0
    const failingGrowthX = Array.from({ length: 20 }, () => 5)
    Object.defineProperty(failingGrowthX, 19, {
      configurable: true,
      get() {
        growthReads += 1
        throw coordinateError
      },
    })
    caught = undefined
    try {
      grid.rebuild(20, failingGrowthX, Array(20).fill(1))
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(coordinateError)
    expect(growthReads).toBe(1)
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 0, 0, 20)).toEqual(beforeCircle)
    expect(collectNeighbors(grid, 0, 20)).toEqual(beforeNeighbors)

    // Следующее успешное перестроение публикует новый снимок.
    grid.rebuild(3, new Float64Array([5, 6, 7]), new Float64Array([1, 1, 1]))
    expect(grid.agentCount).toBe(3)
    expect(grid.activeAgentCount).toBe(3)
    expect(collectCircle(grid, 0, 0, 20).map((neighbor) => neighbor.index)).toEqual([
      0, 1, 2,
    ])
    expect(collectNeighbors(grid, 0, 20).map((neighbor) => neighbor.index)).toEqual([
      1, 2,
    ])

    grid.rebuild(
      20,
      new Float64Array(20).fill(5),
      new Float64Array(20).fill(1),
    )
    expect(grid.agentCount).toBe(20)
    expect(grid.activeAgentCount).toBe(20)
    expect(collectCircle(grid, 5, 1, 0).map((neighbor) => neighbor.index)).toEqual(
      Array.from({ length: 20 }, (_, index) => index),
    )
  })

  it('не читает ArrayLike повторно: геттеры координат и маски вызываются один раз', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    grid.rebuild(2, new Float64Array([1, 2]), new Float64Array([1, 1]))

    const repeatError = new RangeError('unexpected repeated coordinate read')
    let xReads = 0
    const xs: ArrayLike<number> = {
      length: 3,
      0: 5,
      2: 7,
      get 1() {
        xReads += 1
        if (xReads > 1) throw repeatError
        return 6
      },
    }
    expect(() => grid.rebuild(3, xs, [1, 1, 1])).not.toThrow()
    expect(xReads).toBe(1)
    expect(grid.agentCount).toBe(3)
    expect(grid.activeAgentCount).toBe(3)
    expect(collectCircle(grid, 0, 0, 20).map((neighbor) => neighbor.index)).toEqual([
      0, 1, 2,
    ])
    expect(collectNeighbors(grid, 0, 20).map((neighbor) => neighbor.index)).toEqual([
      1, 2,
    ])

    let maskReads = 0
    const mask: SpatialActiveMask = {
      length: 3,
      0: 1,
      2: 1,
      get 1() {
        maskReads += 1
        if (maskReads > 1) throw repeatError
        return 1
      },
    }
    expect(() =>
      grid.rebuild(3, [5, 6, 7], [1, 1, 1], mask),
    ).not.toThrow()
    expect(maskReads).toBe(1)
    expect(grid.agentCount).toBe(3)
    expect(grid.activeAgentCount).toBe(3)
    expect(collectNeighbors(grid, 0, 20).map((neighbor) => neighbor.index)).toEqual([
      1, 2,
    ])
  })

  it('запрещает вложенный rebuild того же экземпляра и не портит внешний снимок', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    grid.rebuild(2, [1, 2], [1, 1])
    let nestedError: unknown
    let nestedCalls = 0
    const xs: ArrayLike<number> = {
      length: 2,
      0: 5,
      get 1() {
        nestedCalls += 1
        try {
          grid.rebuild(2, [8, 9], [1, 1])
        } catch (error) {
          nestedError = error
        }
        return 6
      },
    }

    expect(() => grid.rebuild(2, xs, [1, 1])).not.toThrow()
    expect(nestedCalls).toBe(1)
    expect(nestedError).toBeInstanceOf(Error)
    expect((nestedError as Error).message).toMatch(/Повторный вход в rebuild/)
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 0, 0, 20).map((neighbor) => neighbor.index).sort()).toEqual([
      0, 1,
    ])
    expect(collectNeighbors(grid, 0, 20)).toEqual([
      { index: 1, deltaX: 1, deltaY: 0, distanceSquared: 1 },
    ])

    // После выхода флаг сбрасывается, обычный rebuild снова работает.
    grid.rebuild(2, [8, 9], [1, 1])
    expect(collectCircle(grid, 8, 1, 0).map((neighbor) => neighbor.index)).toEqual([0])
    expect(collectCircle(grid, 9, 1, 0).map((neighbor) => neighbor.index)).toEqual([1])
  })

  it('сохраняет старый снимок при неперехваченной ошибке вложенного rebuild', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    grid.rebuild(2, [1, 2], [1, 1])
    const beforeCircle = collectCircle(grid, 0, 0, 20)
    const beforeNeighbors = collectNeighbors(grid, 0, 20)

    const xs: ArrayLike<number> = {
      length: 2,
      0: 5,
      get 1() {
        grid.rebuild(2, [8, 9], [1, 1])
        return 6
      },
    }
    expect(() => grid.rebuild(2, xs, [1, 1])).toThrow(/Повторный вход в rebuild/)
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 0, 0, 20)).toEqual(beforeCircle)
    expect(collectNeighbors(grid, 0, 20)).toEqual(beforeNeighbors)

    grid.rebuild(2, [8, 9], [1, 1])
    expect(grid.agentCount).toBe(2)
    expect(grid.activeAgentCount).toBe(2)
    expect(collectCircle(grid, 8, 1, 0).map((neighbor) => neighbor.index)).toEqual([0])
    expect(collectCircle(grid, 9, 1, 0).map((neighbor) => neighbor.index)).toEqual([1])
  })

  it('разрешает вложенный rebuild другого экземпляра', () => {
    const firstGrid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    const secondGrid = new SpatialHashGrid({
      bounds: { x: -4.3, y: -1.25, width: 10.1, height: 8.7 },
      cellSizeM: 2,
    })
    const xs: ArrayLike<number> = {
      length: 2,
      0: 5,
      get 1() {
        secondGrid.rebuild(2, [8, 9], [1, 1])
        return 6
      },
    }

    firstGrid.rebuild(2, xs, [1, 1])
    expect(firstGrid.activeAgentCount).toBe(2)
    expect(secondGrid.activeAgentCount).toBe(2)
    expect(
      collectCircle(firstGrid, 0, 0, 20).map((neighbor) => neighbor.index).sort(),
    ).toEqual([0, 1])
    expect(
      collectCircle(secondGrid, 0, 0, 20).map((neighbor) => neighbor.index).sort(),
    ).toEqual([0, 1])
    expect(
      collectCircle(firstGrid, 5, 1, 0).map((neighbor) => neighbor.index),
    ).toEqual([0])
    expect(
      collectCircle(firstGrid, 6, 1, 0).map((neighbor) => neighbor.index),
    ).toEqual([1])
    expect(
      collectCircle(secondGrid, 8, 1, 0).map((neighbor) => neighbor.index),
    ).toEqual([0])
    expect(
      collectCircle(secondGrid, 9, 1, 0).map((neighbor) => neighbor.index),
    ).toEqual([1])
  })

  it('проверяет аргументы перестроения и запросов', () => {
    const grid = new SpatialHashGrid({
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      cellSizeM: 2,
    })
    const xs = new Float64Array([1, 2])
    const ys = new Float64Array([1, 2])
    expect(() => grid.rebuild(-1, xs, ys)).toThrow(RangeError)
    expect(() => grid.rebuild(1.5, xs, ys)).toThrow(RangeError)
    expect(() => grid.rebuild(3, xs, ys)).toThrow(RangeError)
    expect(() => grid.rebuild(2, xs, ys, new Uint8Array(1))).toThrow(RangeError)
    expect(() =>
      grid.rebuild(2, new Float64Array([1, Number.NaN]), ys),
    ).toThrow(RangeError)
    // Неактивный агент с нечисловой координатой не мешает перестроению.
    expect(() =>
      grid.rebuild(
        2,
        new Float64Array([1, Number.NaN]),
        ys,
        new Uint8Array([1, 0]),
      ),
    ).not.toThrow()

    grid.rebuild(2, xs, ys)
    const visitor: SpatialNeighborVisitor = () => undefined
    expect(() => grid.forEachNeighbors(-1, 1, visitor)).toThrow(RangeError)
    expect(() => grid.forEachNeighbors(0.5, 1, visitor)).toThrow(RangeError)
    expect(() => grid.forEachNeighbors(2, 1, visitor)).toThrow(RangeError)
    expect(() => grid.forEachNeighbors(0, -1, visitor)).toThrow(RangeError)
    expect(() => grid.forEachNeighbors(0, Number.NaN, visitor)).toThrow(RangeError)
    expect(() => grid.forEachInCircle(0, 0, Number.POSITIVE_INFINITY, visitor)).toThrow(
      RangeError,
    )
    expect(() => grid.forEachInCircle(Number.NaN, 0, 1, visitor)).toThrow(RangeError)
  })
})
