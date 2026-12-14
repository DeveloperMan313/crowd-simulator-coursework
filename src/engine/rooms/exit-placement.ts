import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import {
  GEOMETRY_EPSILON,
  checkPosition,
  distanceBetweenSegments,
  getNormalizedPolygonSegments,
  isSupportedNumber,
  isSupportedPoint,
  type GeometrySegment,
} from '@/engine/geometry'
import { DEFAULT_SPATIAL_CELL_SIZE_M, SpatialHashGrid } from '@/engine/spatial'

export interface ExitPlacementSnapshot {
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly radiusM: ArrayLike<number>
}

export interface ExitPlacementOptions {
  /** Шаг колец поиска безопасной позиции у двери, м. */
  readonly stepM?: number
  /** Максимальный радиус поиска безопасной позиции, м. */
  readonly maxSearchRadiusM?: number
  /** Число направлений на каждом кольце. */
  readonly directionsPerRing?: number
  /** Размер ячейки пространственного индекса для проверки соседей, м. */
  readonly spatialCellSizeM?: number
}

interface NormalizedExitPlacementOptions {
  readonly stepM: number
  readonly maxSearchRadiusM: number
  readonly directionsPerRing: number
  readonly spatialCellSizeM: number
}

export const DEFAULT_EXIT_SEARCH_STEP_M = 0.25
export const DEFAULT_EXIT_SEARCH_MAX_RADIUS_M = 5
export const DEFAULT_EXIT_SEARCH_DIRECTIONS = 16

function normalizeOptions(
  options: ExitPlacementOptions = {},
): NormalizedExitPlacementOptions {
  const stepM = options.stepM ?? DEFAULT_EXIT_SEARCH_STEP_M
  if (!isSupportedNumber(stepM) || stepM <= 0) {
    throw new RangeError('Шаг поиска выхода должен быть положительным конечным числом')
  }
  const maxSearchRadiusM =
    options.maxSearchRadiusM ?? DEFAULT_EXIT_SEARCH_MAX_RADIUS_M
  if (!isSupportedNumber(maxSearchRadiusM) || maxSearchRadiusM < 0) {
    throw new RangeError(
      'Максимальный радиус поиска выхода должен быть неотрицательным конечным числом',
    )
  }
  const directionsPerRing =
    options.directionsPerRing ?? DEFAULT_EXIT_SEARCH_DIRECTIONS
  if (
    !Number.isSafeInteger(directionsPerRing) ||
    directionsPerRing < 1 ||
    directionsPerRing > 4096
  ) {
    throw new RangeError(
      'Число направлений поиска выхода должно быть целым числом от 1 до 4096',
    )
  }
  const spatialCellSizeM =
    options.spatialCellSizeM ?? DEFAULT_SPATIAL_CELL_SIZE_M
  if (!isSupportedNumber(spatialCellSizeM) || spatialCellSizeM <= 0) {
    throw new RangeError(
      'Размер ячейки пространственного индекса должен быть положительным конечным числом',
    )
  }
  return { stepM, maxSearchRadiusM, directionsPerRing, spatialCellSizeM }
}

interface PlacedAgent {
  readonly x: number
  readonly y: number
  readonly radiusM: number
}

function collectObstacleSegments(map: MapEntity): GeometrySegment[] {
  const segments: GeometrySegment[] = []
  for (const obstacle of map.obstacles) {
    if (!obstacle.vertices.every(isSupportedPoint)) continue
    if (obstacle.closed) {
      if (obstacle.vertices.length < 3) continue
      for (const segment of getNormalizedPolygonSegments(obstacle.vertices)) {
        segments.push({
          start: { x: segment.start.x, y: segment.start.y },
          end: { x: segment.end.x, y: segment.end.y },
        })
      }
    } else {
      for (let index = 0; index < obstacle.vertices.length - 1; index += 1) {
        const start = obstacle.vertices[index]!
        const end = obstacle.vertices[index + 1]!
        segments.push({
          start: { x: start.x, y: start.y },
          end: { x: end.x, y: end.y },
        })
      }
    }
  }
  return segments
}

/**
 * Рабочее пространство одного шага обслуживания помещений.
 *
 * Пространственный индекс строится лениво один раз по снимку активных
 * агентов до первого выхода. Агенты, вошедшие в помещения в этом же шаге,
 * помечаются удалёнными, а выведенные агенты добавляются в наложение и
 * учитываются как соседи для последующих выходов без перестроения индекса.
 * Поиск кандидатов, проверки стен и соседей детерминированы.
 */
export class ExitPlacementWorkspace {
  private readonly map: MapEntity
  private readonly options: NormalizedExitPlacementOptions
  private readonly snapshot: ExitPlacementSnapshot
  private readonly count: number
  private readonly initialActiveMask: Uint8Array
  private readonly removed = new Set<number>()
  private readonly placed = new Map<number, PlacedAgent>()
  private readonly candidatePoint: Vec2 = { x: 0, y: 0 }
  private readonly doorPoint: Vec2 = { x: 0, y: 0 }
  private readonly obstacleSegments: readonly GeometrySegment[]
  private readonly directionsX: Float64Array
  private readonly directionsY: Float64Array
  private grid: SpatialHashGrid | null = null
  private maxNeighborRadiusM = 0

  constructor(
    map: MapEntity,
    snapshot: ExitPlacementSnapshot,
    activeMask: ArrayLike<boolean | number> | null | undefined,
    options: ExitPlacementOptions = {},
  ) {
    this.map = map
    this.options = normalizeOptions(options)
    this.snapshot = snapshot
    this.obstacleSegments = collectObstacleSegments(map)
    const count = snapshot.radiusM.length
    if (snapshot.x.length !== count || snapshot.y.length !== count) {
      throw new RangeError('Массивы снимка позиций и радиусов должны иметь одинаковую длину')
    }
    if (activeMask && activeMask.length < count) {
      throw new RangeError('Маска активности короче массива радиусов')
    }
    this.count = count
    this.initialActiveMask = new Uint8Array(count)
    for (let index = 0; index < count; index += 1) {
      this.initialActiveMask[index] = activeMask && !activeMask[index] ? 0 : 1
      const radius = snapshot.radiusM[index]
      if (
        radius === undefined ||
        !isSupportedNumber(radius) ||
        radius < 0
      ) {
        throw new RangeError(`Радиус агента ${index} должен быть неотрицательным конечным числом`)
      }
    }
    const directions = this.options.directionsPerRing
    this.directionsX = new Float64Array(directions)
    this.directionsY = new Float64Array(directions)
    for (let index = 0; index < directions; index += 1) {
      const angle = (2 * Math.PI * index) / directions
      this.directionsX[index] = Math.cos(angle)
      this.directionsY[index] = Math.sin(angle)
    }
  }

  /** Исключает агента из проверок соседей (например, после входа в помещение). */
  markRemoved(agentIndex: number): void {
    this.removed.add(agentIndex)
    this.placed.delete(agentIndex)
  }

  /**
   * Ищет ближайшую допустимую позицию для выхода агента у точки двери.
   * Кандидат обязан пропускать диск агента по геометрии карты и не
   * пересекаться с активными соседями и уже выведенными агентами.
   */
  findSafePosition(
    agentIndex: number,
    doorPosition: Vec2,
    agentRadiusM: number,
  ): Vec2 | null {
    if (!isSupportedPoint(doorPosition)) return null
    if (!isSupportedNumber(agentRadiusM) || agentRadiusM < 0) {
      throw new RangeError('Радиус выходящего агента должен быть неотрицательным конечным числом')
    }
    this.ensureGrid()
    this.doorPoint.x = doorPosition.x
    this.doorPoint.y = doorPosition.y

    if (
      this.isCandidateAllowed(
        agentIndex,
        doorPosition.x,
        doorPosition.y,
        agentRadiusM,
      )
    ) {
      return { x: doorPosition.x, y: doorPosition.y }
    }

    const step = this.options.stepM
    const maxRadius = this.options.maxSearchRadiusM
    if (maxRadius <= 0) return null
    const ringCount = Math.ceil(maxRadius / step)
    const directions = this.options.directionsPerRing
    for (let ring = 1; ring <= ringCount; ring += 1) {
      const distance = Math.min(ring * step, maxRadius)
      for (let direction = 0; direction < directions; direction += 1) {
        const x = doorPosition.x + this.directionsX[direction]! * distance
        const y = doorPosition.y + this.directionsY[direction]! * distance
        if (this.isCandidateAllowed(agentIndex, x, y, agentRadiusM)) {
          return { x, y }
        }
      }
    }
    return null
  }

  private ensureGrid(): void {
    if (this.grid) return
    let maxRadius = 0
    for (let index = 0; index < this.count; index += 1) {
      const radius = this.snapshot.radiusM[index]!
      if (radius > maxRadius) maxRadius = radius
    }
    this.maxNeighborRadiusM = maxRadius
    const active = new Uint8Array(this.count)
    for (let index = 0; index < this.count; index += 1) {
      active[index] =
        this.initialActiveMask[index] && !this.removed.has(index) ? 1 : 0
    }
    const grid = new SpatialHashGrid({
      bounds: this.map.bounds,
      cellSizeM: this.options.spatialCellSizeM,
    })
    grid.rebuild(this.count, this.snapshot.x, this.snapshot.y, active)
    this.grid = grid
  }

  private isCandidateAllowed(
    agentIndex: number,
    x: number,
    y: number,
    radiusM: number,
  ): boolean {
    const point = this.candidatePoint
    point.x = x
    point.y = y
    if (!checkPosition(this.map, point, radiusM).allowed) return false
    // Кандидат должен находиться в той же связной области, что и дверь:
    // отрезок от двери не должен пересекать стены или границу препятствия.
    if (
      (x !== this.doorPoint.x || y !== this.doorPoint.y) &&
      this.obstacleSegments.length > 0
    ) {
      for (const segment of this.obstacleSegments) {
        const distance = distanceBetweenSegments(
          this.doorPoint,
          point,
          segment.start,
          segment.end,
        )
        if (!Number.isFinite(distance) || distance <= GEOMETRY_EPSILON) {
          return false
        }
      }
    }

    const grid = this.grid!
    const maxNeighborRadius = this.maxNeighborRadiusM
    const queryRadius = radiusM + maxNeighborRadius
    let blocked = false
    const visitor = (
      neighborIndex: number,
      _deltaX: number,
      _deltaY: number,
      distanceSquared: number,
    ): boolean => {
      if (neighborIndex === agentIndex) return true
      if (this.removed.has(neighborIndex)) return true
      const neighborRadius = this.snapshot.radiusM[neighborIndex]!
      const required = radiusM + neighborRadius
      if (distanceSquared < required * required) {
        blocked = true
        return false
      }
      return true
    }
    grid.forEachInCircle(x, y, queryRadius, visitor)
    if (blocked) return false

    for (const [placedIndex, placed] of this.placed) {
      if (placedIndex === agentIndex) continue
      if (this.removed.has(placedIndex)) continue
      const dx = placed.x - x
      const dy = placed.y - y
      const required = radiusM + placed.radiusM
      if (dx * dx + dy * dy < required * required) return false
    }
    return true
  }

  /** Фиксирует успешное размещение выведенного агента для последующих проверок. */
  commitPlacement(agentIndex: number, x: number, y: number, radiusM: number): void {
    this.placed.set(agentIndex, { x, y, radiusM })
    this.removed.delete(agentIndex)
  }
}
