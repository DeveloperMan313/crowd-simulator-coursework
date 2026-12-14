import type { Vec2 } from '@/models/common'
import { isSupportedNumber } from '@/engine/geometry'

/**
 * Узкий структурный интерфейс источника направлений, совместимый с
 * NavigationSystem. Третий аргумент — фактический радиус агента: источник
 * использует его для проверки достижения точки (дверь внутри круга) и
 * локального возврата направления из полосы у стены, тогда как поле потока
 * по-прежнему строится на едином максимальном радиусе.
 */
export interface PhysicsNavigationDirectionSample {
  readonly status: 'ok' | 'unreachable'
  readonly direction: Vec2
  readonly atGoal?: boolean
}

export interface PhysicsNavigationSource {
  sampleDirection(
    goalPointId: string,
    position: Vec2,
    radiusM: number,
  ): PhysicsNavigationDirectionSample
}

export type PhysicsGoalResolver = (agentIndex: number) => string | null | undefined

export type PhysicsGoalSource =
  | PhysicsGoalResolver
  | ArrayLike<string | null | undefined>

export interface NavigationSamplingRequest {
  readonly count: number
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  /** Фактический радиус каждого агента, передаётся источнику направления. */
  readonly radiusM: ArrayLike<number>
  readonly goalPointIds: PhysicsGoalSource
  readonly active?: ArrayLike<boolean | number> | null
}

function resolveGoal(
  goals: PhysicsGoalSource,
  agentIndex: number,
): string | null | undefined {
  if (typeof goals === 'function') return goals(agentIndex)
  return goals[agentIndex]
}

/**
 * Заполняет SoA-массивы единичных навигационных направлений для шага физики.
 * Для неактивных агентов, отсутствующей/недоступной цели, достигнутой цели
 * или нулевого направления записывается (0, 0). Не выделяет объектов на агента.
 *
 * Возвращает число активных агентов с ненулевым направлением.
 */
export function sampleNavigationDirections(
  source: PhysicsNavigationSource,
  request: NavigationSamplingRequest,
  outDirectionX: Float64Array,
  outDirectionY: Float64Array,
): number {
  const {
    count,
    x,
    y,
    radiusM,
    goalPointIds,
    active = null,
  } = request
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError('Число агентов должно быть неотрицательным целым числом')
  }
  if (
    count > x.length ||
    count > y.length ||
    count > radiusM.length ||
    count > outDirectionX.length ||
    count > outDirectionY.length
  ) {
    throw new RangeError('Число агентов превышает длину массивов адаптера направлений')
  }
  if (active && count > active.length) {
    throw new RangeError('Число агентов превышает длину маски активности')
  }
  if (typeof goalPointIds !== 'function' && count > goalPointIds.length) {
    throw new RangeError('Число агентов превышает длину массива целей')
  }

  const position: Vec2 = { x: 0, y: 0 }
  let sampledCount = 0
  for (let index = 0; index < count; index += 1) {
    outDirectionX[index] = 0
    outDirectionY[index] = 0
    if (active && !active[index]) continue
    const agentRadiusM = radiusM[index]
    if (
      agentRadiusM === undefined ||
      !isSupportedNumber(agentRadiusM) ||
      agentRadiusM < 0
    ) {
      throw new RangeError(
        `Радиус активного агента ${index} должен быть неотрицательным конечным числом`,
      )
    }
    const px = x[index]
    const py = y[index]
    if (
      px === undefined ||
      py === undefined ||
      !isSupportedNumber(px) ||
      !isSupportedNumber(py)
    ) {
      continue
    }
    const goalPointId = resolveGoal(goalPointIds, index)
    if (
      goalPointId === null ||
      goalPointId === undefined ||
      goalPointId.length === 0
    ) {
      continue
    }
    position.x = px
    position.y = py
    const sample = source.sampleDirection(goalPointId, position, agentRadiusM)
    if (sample.status !== 'ok' || sample.atGoal === true) continue
    const dx = sample.direction.x
    const dy = sample.direction.y
    if (!isSupportedNumber(dx) || !isSupportedNumber(dy)) continue
    const length = Math.hypot(dx, dy)
    if (!Number.isFinite(length) || length <= 0) continue
    outDirectionX[index] = dx / length
    outDirectionY[index] = dy / length
    sampledCount += 1
  }
  return sampledCount
}
