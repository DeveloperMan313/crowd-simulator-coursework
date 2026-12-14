import type { MapEntity } from '@/models/map'
import { isSupportedNumber } from '@/engine/geometry'
import {
  DEFAULT_SPATIAL_CELL_SIZE_M,
  SpatialHashGrid,
  type SpatialNeighborVisitor,
} from '@/engine/spatial'
import { PreparedPhysicsGeometry } from './collision-geometry'

export const DEFAULT_PHYSICS_NEIGHBOR_RADIUS_M = 2
export const DEFAULT_PHYSICS_MAX_DEVIATION_DEG = 30
export const DEFAULT_PHYSICS_FOLLOW_WEIGHT = 1
export const DEFAULT_PHYSICS_SEPARATION_WEIGHT = 1
export const DEFAULT_PHYSICS_OVERLAP_TOLERANCE_M = 0.02
export const DEFAULT_PHYSICS_COLLISION_ITERATIONS = 3

const MIN_DIRECTION_SPEED_MPS = 1e-9
const MIN_DIRECTION_LENGTH = 1e-12
/** Запас, после которого знак dot достаточно надёжен без atan2. */
const ALIGNMENT_FAST_PATH_MARGIN = 1e-10
/** Компенсация округления double при вычислении угла ровно у границы. */
const ANGLE_ROUNDING_GUARD = 8 * Number.EPSILON
const MAX_ARRAY_LENGTH = 0x7fffffff
const TWO_PI = 2 * Math.PI

/**
 * Детерминированный угол направления от агента с меньшим индексом к агенту
 * с большим индексом при совпадающих центрах. Зависит только от пары
 * индексов, поэтому одинаков между шагами и запусками и не создаёт дрейфа.
 * Для обратного порядка пары направление берётся с противоположным знаком.
 */
function coincidentPairAngle(first: number, second: number): number {
  const low = first < second ? first : second
  const high = first < second ? second : first
  let hash = Math.imul(low + 1, 0x9e3779b1)
  hash ^= Math.imul(high + 1, 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d)
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b)
  hash = (hash ^ (hash >>> 16)) >>> 0
  return (hash / 0x100000000) * TWO_PI
}

export interface PhysicsOptions {
  readonly neighborRadiusM?: number
  readonly maxDeviationDeg?: number
  readonly followWeight?: number
  readonly separationWeight?: number
  readonly overlapToleranceM?: number
  readonly collisionIterations?: number
  readonly spatialCellSizeM?: number
}

export interface NormalizedPhysicsOptions {
  readonly neighborRadiusM: number
  readonly maxDeviationDeg: number
  readonly maxDeviationRad: number
  readonly followWeight: number
  readonly separationWeight: number
  readonly overlapToleranceM: number
  readonly collisionIterations: number
  readonly spatialCellSizeM: number
}

export interface PhysicsAgentParameters {
  readonly radiusM: ArrayLike<number>
  readonly maxSpeedMps: ArrayLike<number>
  readonly accelerationMps2: ArrayLike<number>
}

export interface PhysicsInitialState {
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly vx?: ArrayLike<number>
  readonly vy?: ArrayLike<number>
}

export interface PhysicsAgentState {
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
}

export interface PhysicsNavigationInput {
  /** Единичные либо произвольные ненулевые направления; (0, 0) — нет навигации. */
  readonly directionX: ArrayLike<number>
  readonly directionY: ArrayLike<number>
}

export interface PhysicsStepInput {
  /** Длительность модельного шага в секундах; должна быть положительной. */
  readonly dt: number
  readonly navigation: PhysicsNavigationInput
  /** 0/false — агент неактивен (например, находится в помещении). */
  readonly active?: ArrayLike<boolean | number> | null
}

export interface PhysicsWorldInput {
  readonly map: MapEntity
  readonly count: number
  readonly parameters: PhysicsAgentParameters
  readonly initialState: PhysicsInitialState
  readonly options?: PhysicsOptions
}

interface StateBuffer {
  x: Float64Array
  y: Float64Array
  vx: Float64Array
  vy: Float64Array
}

function validateNonNegative(value: number, field: string): number {
  if (!isSupportedNumber(value) || value < 0) {
    throw new RangeError(`${field} должно быть неотрицательным конечным числом`)
  }
  return value
}

export function normalizePhysicsOptions(
  options: PhysicsOptions = {},
): NormalizedPhysicsOptions {
  const neighborRadiusM =
    options.neighborRadiusM ?? DEFAULT_PHYSICS_NEIGHBOR_RADIUS_M
  if (!isSupportedNumber(neighborRadiusM) || neighborRadiusM <= 0) {
    throw new RangeError('Радиус согласования должен быть положительным конечным числом')
  }
  const maxDeviationDeg =
    options.maxDeviationDeg ?? DEFAULT_PHYSICS_MAX_DEVIATION_DEG
  if (
    !isSupportedNumber(maxDeviationDeg) ||
    maxDeviationDeg < 0 ||
    maxDeviationDeg > 180
  ) {
    throw new RangeError('Максимальное отклонение должно быть в пределах от 0 до 180°')
  }
  const followWeight = validateNonNegative(
    options.followWeight ?? DEFAULT_PHYSICS_FOLLOW_WEIGHT,
    'Вес следования',
  )
  const separationWeight = validateNonNegative(
    options.separationWeight ?? DEFAULT_PHYSICS_SEPARATION_WEIGHT,
    'Вес разделения',
  )
  const overlapToleranceM = validateNonNegative(
    options.overlapToleranceM ?? DEFAULT_PHYSICS_OVERLAP_TOLERANCE_M,
    'Допуск пересечений',
  )
  const collisionIterations =
    options.collisionIterations ?? DEFAULT_PHYSICS_COLLISION_ITERATIONS
  if (
    !Number.isSafeInteger(collisionIterations) ||
    collisionIterations < 0
  ) {
    throw new RangeError('Число итераций разрешения пересечений должно быть целым неотрицательным')
  }
  const spatialCellSizeM =
    options.spatialCellSizeM ?? DEFAULT_SPATIAL_CELL_SIZE_M
  if (!isSupportedNumber(spatialCellSizeM) || spatialCellSizeM <= 0) {
    throw new RangeError('Размер ячейки пространственного индекса должен быть положительным конечным числом')
  }
  const maxDeviationRad = (maxDeviationDeg * Math.PI) / 180
  return Object.freeze({
    neighborRadiusM,
    maxDeviationDeg,
    maxDeviationRad,
    followWeight,
    separationWeight,
    overlapToleranceM,
    collisionIterations,
    spatialCellSizeM,
  })
}

function createBuffer(count: number): StateBuffer {
  return {
    x: new Float64Array(count),
    y: new Float64Array(count),
    vx: new Float64Array(count),
    vy: new Float64Array(count),
  }
}

function validateStateLengths(
  count: number,
  state: PhysicsInitialState,
): void {
  if (
    count > state.x.length ||
    count > state.y.length ||
    (state.vx && count > state.vx.length) ||
    (state.vy && count > state.vy.length)
  ) {
    throw new RangeError('Число агентов превышает длину массивов начального состояния')
  }
}

function readSupportedStateValue(
  source: ArrayLike<number>,
  index: number,
  field: string,
): number {
  const value = source[index]
  if (value === undefined || !isSupportedNumber(value)) {
    throw new RangeError(`${field} агента ${index} должно быть конечным числом`)
  }
  return value
}

/**
 * Детерминированный шаг физики толпы с двойной буферизацией SoA.
 *
 * Шаг читает только опубликованное предыдущее состояние и опубликованный
 * SpatialHashGrid, затем полностью записывает второй буфер и переключает
 * указатель. Поэтому соседи не видят частично обновлённые координаты или
 * скорости, а неактивные агенты (например, находящиеся в помещении)
 * копируются без изменений и исключаются из соседских запросов.
 */
export class PhysicsWorld {
  readonly agentCount: number
  readonly options: NormalizedPhysicsOptions
  readonly maxRadiusM: number

  private readonly geometry: PreparedPhysicsGeometry
  private readonly radiusM: Float64Array
  private readonly maxSpeedMps: Float64Array
  private readonly accelerationMps2: Float64Array
  private readonly spatialGrid: SpatialHashGrid
  private readonly buffers: [StateBuffer, StateBuffer]
  private readonly correctionX: Float64Array
  private readonly correctionY: Float64Array
  private currentIndex = 0
  private moveResultX = 0
  private moveResultY = 0

  constructor(input: PhysicsWorldInput) {
    const { map, count, parameters, initialState } = input
    if (
      !Number.isSafeInteger(count) ||
      count < 0 ||
      count > MAX_ARRAY_LENGTH
    ) {
      throw new RangeError('Число агентов должно быть неотрицательным целым числом')
    }
    if (
      count > parameters.radiusM.length ||
      count > parameters.maxSpeedMps.length ||
      count > parameters.accelerationMps2.length
    ) {
      throw new RangeError('Число агентов превышает длину массивов параметров')
    }
    validateStateLengths(count, initialState)

    this.options = normalizePhysicsOptions(input.options)
    this.agentCount = count
    this.geometry = new PreparedPhysicsGeometry(map)
    this.radiusM = new Float64Array(count)
    this.maxSpeedMps = new Float64Array(count)
    this.accelerationMps2 = new Float64Array(count)
    let maxRadiusM = 0
    for (let index = 0; index < count; index += 1) {
      const radius = parameters.radiusM[index]
      const maxSpeed = parameters.maxSpeedMps[index]
      const acceleration = parameters.accelerationMps2[index]
      if (
        radius === undefined ||
        !isSupportedNumber(radius) ||
        radius < 0
      ) {
        throw new RangeError(
          `Радиус агента ${index} должен быть неотрицательным конечным числом`,
        )
      }
      if (
        maxSpeed === undefined ||
        !isSupportedNumber(maxSpeed) ||
        maxSpeed < 0
      ) {
        throw new RangeError(
          `Максимальная скорость агента ${index} должна быть неотрицательным конечным числом`,
        )
      }
      if (
        acceleration === undefined ||
        !isSupportedNumber(acceleration) ||
        acceleration < 0
      ) {
        throw new RangeError(
          `Ускорение агента ${index} должно быть неотрицательным конечным числом`,
        )
      }
      this.radiusM[index] = radius
      this.maxSpeedMps[index] = maxSpeed
      this.accelerationMps2[index] = acceleration
      if (radius > maxRadiusM) maxRadiusM = radius
    }
    this.maxRadiusM = maxRadiusM
    this.spatialGrid = new SpatialHashGrid({
      bounds: map.bounds,
      cellSizeM: this.options.spatialCellSizeM,
    })
    this.buffers = [createBuffer(count), createBuffer(count)]
    this.correctionX = new Float64Array(count)
    this.correctionY = new Float64Array(count)
    this.loadState(this.buffers[0]!, initialState)
  }

  /** Опубликованное состояние после последнего завершённого шага. */
  get state(): PhysicsAgentState {
    return this.buffers[this.currentIndex]!
  }

  /** Сбрасывает опубликованное состояние в новые начальные координаты и скорости. */
  reset(initialState: PhysicsInitialState): void {
    validateStateLengths(this.agentCount, initialState)
    this.loadState(this.buffers[this.currentIndex]!, initialState)
  }

  /**
   * Точечно размещает агента (например, вышедшего из помещения) в допустимой
   * точке с обнулением скорости. Меняет только этот слот опубликованного
   * буфера, не копирует и не сбрасывает остальную толпу; на следующем шаге
   * агент попадает в SpatialHashGrid и становится виден соседям.
   */
  placeAgent(agentIndex: number, x: number, y: number): void {
    if (
      !Number.isSafeInteger(agentIndex) ||
      agentIndex < 0 ||
      agentIndex >= this.agentCount
    ) {
      throw new RangeError('Индекс агента выходит за границы мира физики')
    }
    if (!isSupportedNumber(x) || !isSupportedNumber(y)) {
      throw new RangeError('Координаты размещения агента должны быть конечными числами')
    }
    const radius = this.radiusM[agentIndex]!
    if (!this.geometry.isPositionAllowed(x, y, radius)) {
      throw new RangeError(
        `Точка размещения агента ${agentIndex} недоступна для радиуса ${radius}`,
      )
    }
    const buffer = this.buffers[this.currentIndex]!
    buffer.x[agentIndex] = x
    buffer.y[agentIndex] = y
    buffer.vx[agentIndex] = 0
    buffer.vy[agentIndex] = 0
  }

  step(input: PhysicsStepInput): PhysicsAgentState {
    const { dt, navigation, active = null } = input
    if (!isSupportedNumber(dt) || dt <= 0) {
      throw new RangeError('Шаг dt должен быть положительным конечным числом')
    }
    const count = this.agentCount
    const { directionX, directionY } = navigation
    if (
      count > directionX.length ||
      count > directionY.length
    ) {
      throw new RangeError('Число агентов превышает длину массивов направлений')
    }
    if (active && count > active.length) {
      throw new RangeError('Число агентов превышает длину маски активности')
    }

    const current = this.buffers[this.currentIndex]!
    const next = this.buffers[1 - this.currentIndex]!
    const curX = current.x
    const curY = current.y
    const curVx = current.vx
    const curVy = current.vy
    const nextX = next.x
    const nextY = next.y
    const nextVx = next.vx
    const nextVy = next.vy
    const radiusM = this.radiusM
    const maxSpeedMps = this.maxSpeedMps
    const accelerationMps2 = this.accelerationMps2
    const {
      neighborRadiusM,
      followWeight,
      separationWeight,
      overlapToleranceM,
      collisionIterations,
    } = this.options
    const maxDeviationRad = this.options.maxDeviationRad
    const cosMaxDeviation = Math.cos(maxDeviationRad)
    const angleLimit = maxDeviationRad - ANGLE_ROUNDING_GUARD

    this.spatialGrid.rebuild(count, curX, curY, active)

    let selfIndex = 0
    let navDirX = 0
    let navDirY = 0
    let hasNavigation = false
    let suitableCount = 0
    let speedSum = 0
    let directionSumX = 0
    let directionSumY = 0
    let separationSumX = 0
    let separationSumY = 0
    let neighborCount = 0

    const neighborVisitor: SpatialNeighborVisitor = (
      neighborIndex,
      deltaX,
      deltaY,
      distanceSquared,
    ) => {
      const distance = Math.sqrt(distanceSquared)
      if (separationWeight > 0 && neighborRadiusM > 0) {
        neighborCount += 1
        let awayX: number
        let awayY: number
        if (distance > 0) {
          awayX = -deltaX / distance
          awayY = -deltaY / distance
        } else {
          const angle = coincidentPairAngle(selfIndex, neighborIndex)
          const sign = selfIndex < neighborIndex ? -1 : 1
          awayX = sign * Math.cos(angle)
          awayY = sign * Math.sin(angle)
        }
        const falloff = 1 - distance / neighborRadiusM
        if (falloff > 0) {
          separationSumX += awayX * falloff
          separationSumY += awayY * falloff
        }
      }

      if (!hasNavigation) return
      const neighborVx = curVx[neighborIndex]!
      const neighborVy = curVy[neighborIndex]!
      const neighborSpeed = Math.hypot(neighborVx, neighborVy)
      if (!(neighborSpeed > MIN_DIRECTION_SPEED_MPS)) return
      const neighborDirX = neighborVx / neighborSpeed
      const neighborDirY = neighborVy / neighborSpeed
      const alignmentDot =
        navDirX * neighborDirX + navDirY * neighborDirY
      if (alignmentDot <= cosMaxDeviation - ALIGNMENT_FAST_PATH_MARGIN) {
        return
      }
      if (alignmentDot <= cosMaxDeviation + ALIGNMENT_FAST_PATH_MARGIN) {
        // Вблизи порога уточняем фактический угол через atan2(|cross|, dot).
        const alignmentCross =
          navDirX * neighborDirY - navDirY * neighborDirX
        const alignmentAngle = Math.atan2(
          Math.abs(alignmentCross),
          alignmentDot,
        )
        if (!(alignmentAngle < angleLimit)) return
      }
      suitableCount += 1
      speedSum += neighborSpeed
      directionSumX += neighborDirX
      directionSumY += neighborDirY
    }

    for (let index = 0; index < count; index += 1) {
      if (active && !active[index]) {
        nextX[index] = curX[index]!
        nextY[index] = curY[index]!
        nextVx[index] = curVx[index]!
        nextVy[index] = curVy[index]!
        continue
      }

      const x = curX[index]!
      const y = curY[index]!
      const velocityX = curVx[index]!
      const velocityY = curVy[index]!
      const maxSpeed = maxSpeedMps[index]!
      const acceleration = accelerationMps2[index]!
      const radius = radiusM[index]!

      const rawNavX = directionX[index]!
      const rawNavY = directionY[index]!
      hasNavigation = false
      navDirX = 0
      navDirY = 0
      if (isSupportedNumber(rawNavX) && isSupportedNumber(rawNavY)) {
        const navLength = Math.hypot(rawNavX, rawNavY)
        if (navLength > MIN_DIRECTION_LENGTH) {
          hasNavigation = true
          navDirX = rawNavX / navLength
          navDirY = rawNavY / navLength
        }
      }

      suitableCount = 0
      speedSum = 0
      directionSumX = 0
      directionSumY = 0
      separationSumX = 0
      separationSumY = 0
      neighborCount = 0
      selfIndex = index
      this.spatialGrid.forEachNeighbors(index, neighborRadiusM, neighborVisitor)

      let followVelocityX = 0
      let followVelocityY = 0
      if (hasNavigation) {
        if (suitableCount > 0) {
          const averageDirectionLength = Math.hypot(
            directionSumX,
            directionSumY,
          )
          let targetDirX = navDirX
          let targetDirY = navDirY
          if (averageDirectionLength > MIN_DIRECTION_LENGTH) {
            targetDirX = directionSumX / averageDirectionLength
            targetDirY = directionSumY / averageDirectionLength
          }
          const averageSpeed = speedSum / suitableCount
          followVelocityX = targetDirX * averageSpeed
          followVelocityY = targetDirY * averageSpeed
        } else {
          followVelocityX = navDirX * maxSpeed
          followVelocityY = navDirY * maxSpeed
        }
      }

      let desiredVelocityX = followVelocityX * followWeight
      let desiredVelocityY = followVelocityY * followWeight
      if (separationWeight > 0 && neighborCount > 0) {
        // Сохраняем величину и затухание, усредняя вклад соседей в радиусе.
        const averageX = separationSumX / neighborCount
        const averageY = separationSumY / neighborCount
        const scale = maxSpeed * separationWeight
        desiredVelocityX += averageX * scale
        desiredVelocityY += averageY * scale
      }

      const desiredLength = Math.hypot(desiredVelocityX, desiredVelocityY)
      if (desiredLength > maxSpeed && desiredLength > 0) {
        const scale = maxSpeed / desiredLength
        desiredVelocityX *= scale
        desiredVelocityY *= scale
      }

      let newVelocityX: number
      let newVelocityY: number
      const deltaVx = desiredVelocityX - velocityX
      const deltaVy = desiredVelocityY - velocityY
      const deltaSpeed = Math.hypot(deltaVx, deltaVy)
      const maxDeltaSpeed = acceleration * dt
      if (deltaSpeed > maxDeltaSpeed && deltaSpeed > 0) {
        const scale = maxDeltaSpeed / deltaSpeed
        newVelocityX = velocityX + deltaVx * scale
        newVelocityY = velocityY + deltaVy * scale
      } else {
        newVelocityX = desiredVelocityX
        newVelocityY = desiredVelocityY
      }
      const newSpeed = Math.hypot(newVelocityX, newVelocityY)
      if (newSpeed > maxSpeed && newSpeed > 0) {
        const scale = maxSpeed / newSpeed
        newVelocityX *= scale
        newVelocityY *= scale
      }

      const candidateX = x + newVelocityX * dt
      const candidateY = y + newVelocityY * dt
      this.resolveAllowedPosition(x, y, candidateX, candidateY, radius)
      const movedX = this.moveResultX
      const movedY = this.moveResultY
      nextX[index] = movedX
      nextY[index] = movedY
      if (movedX === candidateX && movedY === candidateY) {
        nextVx[index] = newVelocityX
        nextVy[index] = newVelocityY
      } else {
        nextVx[index] = (movedX - x) / dt
        nextVy[index] = (movedY - y) / dt
      }
    }

    if (
      collisionIterations > 0 &&
      2 * this.maxRadiusM - overlapToleranceM > 0
    ) {
      const correctionX = this.correctionX
      const correctionY = this.correctionY
      let pairFirst = 0

      for (let iteration = 0; iteration < collisionIterations; iteration += 1) {
        this.spatialGrid.rebuild(count, nextX, nextY, active)
        correctionX.fill(0, 0, count)
        correctionY.fill(0, 0, count)
        let hasOverlap = false

        const detectVisitor: SpatialNeighborVisitor = (
          neighborIndex,
          deltaX,
          deltaY,
          distanceSquared,
        ) => {
          if (neighborIndex <= pairFirst) return
          const firstRadius = radiusM[pairFirst]!
          const secondRadius = radiusM[neighborIndex]!
          const targetDistance =
            firstRadius + secondRadius - overlapToleranceM
          if (targetDistance <= 0) return
          if (distanceSquared >= targetDistance * targetDistance) return
          const distance = Math.sqrt(distanceSquared)
          let normalX: number
          let normalY: number
          if (distance > 0) {
            normalX = deltaX / distance
            normalY = deltaY / distance
          } else {
            const angle = coincidentPairAngle(pairFirst, neighborIndex)
            normalX = Math.cos(angle)
            normalY = Math.sin(angle)
          }
          const halfPenetration = (targetDistance - distance) * 0.5
          correctionX[pairFirst] =
            correctionX[pairFirst]! - normalX * halfPenetration
          correctionY[pairFirst] =
            correctionY[pairFirst]! - normalY * halfPenetration
          correctionX[neighborIndex] =
            correctionX[neighborIndex]! + normalX * halfPenetration
          correctionY[neighborIndex] =
            correctionY[neighborIndex]! + normalY * halfPenetration
          hasOverlap = true
        }

        for (let index = 0; index < count; index += 1) {
          if (active && !active[index]) continue
          pairFirst = index
          const queryRadius = radiusM[index]! + this.maxRadiusM
          if (queryRadius > 0) {
            this.spatialGrid.forEachNeighbors(
              index,
              queryRadius,
              detectVisitor,
            )
          }
        }
        if (!hasOverlap) break

        for (let index = 0; index < count; index += 1) {
          if (active && !active[index]) continue
          const correctionDeltaX = correctionX[index]!
          const correctionDeltaY = correctionY[index]!
          if (correctionDeltaX === 0 && correctionDeltaY === 0) continue
          const fromX = nextX[index]!
          const fromY = nextY[index]!
          this.resolveAllowedPosition(
            fromX,
            fromY,
            fromX + correctionDeltaX,
            fromY + correctionDeltaY,
            radiusM[index]!,
          )
          nextX[index] = this.moveResultX
          nextY[index] = this.moveResultY
        }
      }
    }

    this.currentIndex = 1 - this.currentIndex
    return this.state
  }

  private loadState(buffer: StateBuffer, state: PhysicsInitialState): void {
    const { x, y, vx, vy } = state
    for (let index = 0; index < this.agentCount; index += 1) {
      buffer.x[index] = readSupportedStateValue(x, index, 'Координата x')
      buffer.y[index] = readSupportedStateValue(y, index, 'Координата y')
      buffer.vx[index] = vx
        ? readSupportedStateValue(vx, index, 'Скорость vx')
        : 0
      buffer.vy[index] = vy
        ? readSupportedStateValue(vy, index, 'Скорость vy')
        : 0
    }
  }

  private resolveAllowedPosition(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    radiusM: number,
  ): void {
    const deltaX = toX - fromX
    const deltaY = toY - fromY
    if (deltaX === 0 && deltaY === 0) {
      this.moveResultX = fromX
      this.moveResultY = fromY
      return
    }
    if (this.geometry.isPathAllowed(fromX, fromY, toX, toY, radiusM)) {
      this.moveResultX = toX
      this.moveResultY = toY
      return
    }
    const tryHorizontalFirst = Math.abs(deltaX) >= Math.abs(deltaY)
    if (tryHorizontalFirst) {
      if (
        deltaX !== 0 &&
        this.geometry.isPathAllowed(fromX, fromY, toX, fromY, radiusM)
      ) {
        this.moveResultX = toX
        this.moveResultY = fromY
        return
      }
      if (
        deltaY !== 0 &&
        this.geometry.isPathAllowed(fromX, fromY, fromX, toY, radiusM)
      ) {
        this.moveResultX = fromX
        this.moveResultY = toY
        return
      }
    } else {
      if (
        deltaY !== 0 &&
        this.geometry.isPathAllowed(fromX, fromY, fromX, toY, radiusM)
      ) {
        this.moveResultX = fromX
        this.moveResultY = toY
        return
      }
      if (
        deltaX !== 0 &&
        this.geometry.isPathAllowed(fromX, fromY, toX, fromY, radiusM)
      ) {
        this.moveResultX = toX
        this.moveResultY = fromY
        return
      }
    }
    this.moveResultX = fromX
    this.moveResultY = fromY
  }
}
