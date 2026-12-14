import type { ScheduleExitPlacement } from './schedule-controller'

export interface MutablePhysicsArrays {
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
}

export interface PhysicsStateArrays {
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly vx?: ArrayLike<number>
  readonly vy?: ArrayLike<number>
}

/**
 * Применяет безопасные позиции выходов к массивам состояния перед следующим
 * шагом PhysicsWorld: координаты меняются, скорость обнуляется. Массивы
 * должны принадлежать вызывающему коду (например, копия world.state для
 * последующего PhysicsWorld.reset).
 */
export function applyExitPlacements(
  placements: readonly ScheduleExitPlacement[],
  state: MutablePhysicsArrays,
): void {
  const count = state.x.length
  if (state.y.length < count) {
    throw new RangeError('Массив y короче массива x')
  }
  for (const placement of placements) {
    const index = placement.agentIndex
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= count ||
      index >= state.y.length ||
      index >= state.vx.length ||
      index >= state.vy.length
    ) {
      throw new RangeError('Индекс размещения выходит за пределы состояния физики')
    }
    state.x[index] = placement.x
    state.y[index] = placement.y
    state.vx[index] = 0
    state.vy[index] = 0
  }
}

/**
 * Возвращает новый снимок состояния с применёнными выходами, пригодный для
 * существующего PhysicsWorld.reset (публичного точечного сеттера у физики нет).
 */
export function cloneStateWithExitPlacements(
  state: PhysicsStateArrays,
  placements: readonly ScheduleExitPlacement[],
): MutablePhysicsArrays {
  const count = state.x.length
  if (state.y.length < count) {
    throw new RangeError('Массив y короче массива x')
  }
  const x = new Float64Array(count)
  const y = new Float64Array(count)
  const vx = new Float64Array(count)
  const vy = new Float64Array(count)
  for (let index = 0; index < count; index += 1) {
    x[index] = state.x[index]!
    y[index] = state.y[index]!
    vx[index] = state.vx?.[index] ?? 0
    vy[index] = state.vy?.[index] ?? 0
  }
  const target = { x, y, vx, vy }
  applyExitPlacements(placements, target)
  return target
}
