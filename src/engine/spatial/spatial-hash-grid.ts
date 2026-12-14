import { isSupportedBounds, isSupportedNumber } from '@/engine/geometry'
import type { MapBounds } from '@/models/map'

/** Размер ячейки по умолчанию, м: совпадает с радиусом согласования Boids. */
export const DEFAULT_SPATIAL_CELL_SIZE_M = 2

const MAX_ARRAY_LENGTH = 0x7fffffff
const MIN_CAPACITY = 16
const CIRCLE_FAST_PATH_RELATIVE_TOLERANCE = 1e-12
const CIRCLE_FAST_PATH_ABSOLUTE_TOLERANCE = 1e-320

export interface SpatialHashGridOptions {
  readonly bounds: MapBounds
  readonly cellSizeM?: number
}

/** Маска активности агентов: ненулевое значение или true — агент активен. */
export type SpatialActiveMask = ArrayLike<boolean | number>

/**
 * Посетитель соседа. `deltaX`/`deltaY` направлены от точки запроса к соседу
 * (`сосед − запрос`), `distanceSquared` — точный квадрат евклидова расстояния.
 * Возврат `false` прекращает обход.
 */
export type SpatialNeighborVisitor = (
  agentIndex: number,
  deltaX: number,
  deltaY: number,
  distanceSquared: number,
) => boolean | void

/**
 * Пространственный хеш-сетка для координат SoA.
 *
 * Ячейки равномерной сетки покрывают `bounds`; сетка поддерживает смещённые
 * границы (например, отрицательные координаты). Перестроение выполняется за
 * O(n + число ячеек) подсчётной сортировкой и сохраняет детерминированный
 * порядок: ячейки обходятся по строкам слева направо, внутри ячейки агенты
 * идут по возрастанию индекса. Каждый активный агент попадает ровно в одну
 * ячейку, поэтому запрос не возвращает дублей.
 *
 * Индекс не знает о группах и стенах: круглый запрос возвращает всех активных
 * соседей по точному евклидову расстоянию, независимо от групп и препятствий.
 * Позиции активных агентов копируются при перестроении, поэтому запросы
 * читают согласованный снимок шага.
 *
 * Ячейка агента вне границ прижимается к ближайшей ячейке сетки, но точное
 * расстояние при запросе всё равно считается по исходным координатам.
 */
export class SpatialHashGrid {
  readonly bounds: MapBounds
  readonly cellSizeM: number
  readonly columns: number
  readonly rows: number
  readonly cellCount: number

  private agentCapacity = 0
  private stagingCapacity = 0
  private rebuilding = false
  private countValue = 0
  private activeCountValue = 0
  private positionX = new Float64Array(0)
  private positionY = new Float64Array(0)
  private active = new Uint8Array(0)
  private agentCell = new Int32Array(0)
  private sortedAgents = new Int32Array(0)
  private cellStart = new Int32Array(0)
  private cellCursor = new Int32Array(0)
  private stagedX = new Float64Array(0)
  private stagedY = new Float64Array(0)
  private stagedActive = new Uint8Array(0)

  constructor(options: SpatialHashGridOptions) {
    const { bounds } = options
    if (!isSupportedBounds(bounds)) {
      throw new RangeError(
        'Границы пространственного индекса должны быть конечными и положительными',
      )
    }
    const cellSizeM = options.cellSizeM ?? DEFAULT_SPATIAL_CELL_SIZE_M
    if (!isSupportedNumber(cellSizeM) || cellSizeM <= 0) {
      throw new RangeError(
        'Размер ячейки пространственного индекса должен быть положительным конечным числом',
      )
    }

    const columns = Math.ceil(bounds.width / cellSizeM)
    const rows = Math.ceil(bounds.height / cellSizeM)
    const cellCount = columns * rows
    if (
      !Number.isSafeInteger(columns) ||
      !Number.isSafeInteger(rows) ||
      !Number.isSafeInteger(cellCount) ||
      columns <= 0 ||
      rows <= 0 ||
      columns > MAX_ARRAY_LENGTH ||
      rows > MAX_ARRAY_LENGTH ||
      cellCount > MAX_ARRAY_LENGTH
    ) {
      throw new RangeError('Сетка пространственного индекса слишком велика для расчёта')
    }

    this.bounds = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    }
    this.cellSizeM = cellSizeM
    this.columns = columns
    this.rows = rows
    this.cellCount = cellCount
    this.cellStart = new Int32Array(cellCount + 1)
    this.cellCursor = new Int32Array(cellCount)
  }

  /** Число слотов последнего перестроения. */
  get agentCount(): number {
    return this.countValue
  }

  /** Число активных агентов, попавших в индекс при последнем перестроении. */
  get activeAgentCount(): number {
    return this.activeCountValue
  }

  /**
   * Перестраивает индекс по снимку SoA-координат `0..count-1`.
   * Неактивные агенты исключаются; их координаты не проверяются.
   * Массивы переиспользуются, пока хватает ёмкости.
   * Повторный вход в `rebuild` того же экземпляра запрещён.
   */
  rebuild(
    count: number,
    x: ArrayLike<number>,
    y: ArrayLike<number>,
    activeMask?: SpatialActiveMask | null,
  ): void {
    if (this.rebuilding) {
      throw new Error(
        'Повторный вход в rebuild того же пространственного индекса не поддерживается',
      )
    }
    this.rebuilding = true
    try {
      this.rebuildInternal(count, x, y, activeMask)
    } finally {
      this.rebuilding = false
    }
  }

  private rebuildInternal(
    count: number,
    x: ArrayLike<number>,
    y: ArrayLike<number>,
    activeMask?: SpatialActiveMask | null,
  ): void {
    if (!Number.isSafeInteger(count) || count < 0 || count > MAX_ARRAY_LENGTH) {
      throw new RangeError('Число агентов должно быть неотрицательным целым числом')
    }
    if (count > x.length || count > y.length) {
      throw new RangeError('Число агентов превышает длину массивов координат')
    }
    if (activeMask && count > activeMask.length) {
      throw new RangeError('Число агентов превышает длину маски активности')
    }

    // Вход читаем ровно один раз в переиспользуемый буфер: источник может
    // бросать или возвращать разные значения при повторном чтении.
    this.ensureStagingCapacity(count)
    const { stagedX, stagedY, stagedActive } = this
    for (let index = 0; index < count; index += 1) {
      let isActive = true
      if (activeMask) {
        const maskValue = activeMask[index]
        isActive = Boolean(maskValue)
      }
      if (!isActive) {
        stagedActive[index] = 0
        continue
      }
      const px = x[index]
      const py = y[index]
      if (
        px === undefined ||
        py === undefined ||
        !isSupportedNumber(px) ||
        !isSupportedNumber(py)
      ) {
        throw new RangeError(
          `Координаты активного агента ${index} должны быть конечными числами`,
        )
      }
      stagedX[index] = px
      stagedY[index] = py
      stagedActive[index] = 1
    }

    // Строим новый снимок из прочитанного буфера и публикуем счётчики только
    // после завершения построения.
    this.ensureCapacity(count)
    const { columns, cellStart, cellCursor, agentCell } = this
    cellStart.fill(0)
    let activeCount = 0

    for (let index = 0; index < count; index += 1) {
      if (stagedActive[index] === 0) {
        this.active[index] = 0
        continue
      }
      const px = stagedX[index]!
      const py = stagedY[index]!
      const column = this.columnForCoordinate(px)
      const row = this.rowForCoordinate(py)
      const cell = row * columns + column
      this.positionX[index] = px
      this.positionY[index] = py
      this.active[index] = 1
      agentCell[index] = cell
      cellStart[cell + 1] = cellStart[cell + 1]! + 1
      activeCount += 1
    }

    for (let cell = 1; cell <= this.cellCount; cell += 1) {
      cellStart[cell] = cellStart[cell]! + cellStart[cell - 1]!
    }
    for (let cell = 0; cell < this.cellCount; cell += 1) {
      cellCursor[cell] = cellStart[cell]!
    }
    for (let index = 0; index < count; index += 1) {
      if (this.active[index] === 0) continue
      const cell = agentCell[index]!
      const writeAt = cellCursor[cell]!
      this.sortedAgents[writeAt] = index
      cellCursor[cell] = writeAt + 1
    }

    this.countValue = count
    this.activeCountValue = activeCount
  }

  /**
   * Индекс ячейки для точки (с прижатием к границам сетки).
   */
  cellIndexAt(x: number, y: number): number {
    if (!isSupportedNumber(x) || !isSupportedNumber(y)) {
      throw new RangeError('Координаты точки должны быть конечными числами')
    }
    return this.rowForCoordinate(y) * this.columns + this.columnForCoordinate(x)
  }

  /**
   * Вызывает посетителя для активных соседей агента `agentIndex` в круге
   * радиуса `radiusM`, исключая самого агента. Для неактивного агента
   * возвращает 0. Не выделяет память на запрос.
   */
  forEachNeighbors(
    agentIndex: number,
    radiusM: number,
    visitor: SpatialNeighborVisitor,
  ): number {
    if (
      !Number.isSafeInteger(agentIndex) ||
      agentIndex < 0 ||
      agentIndex >= this.countValue
    ) {
      throw new RangeError('Индекс агента выходит за границы проиндексированных слотов')
    }
    const radius = validateRadius(radiusM)
    if (this.active[agentIndex] === 0) return 0
    const x = this.positionX[agentIndex]!
    const y = this.positionY[agentIndex]!
    return this.queryCircle(x, y, radius, agentIndex, visitor)
  }

  /**
   * Вызывает посетителя для всех активных агентов в круге радиуса `radiusM`
   * вокруг точки `(x, y)`. Агент, находящийся точно на границе круга,
   * включается. Не выделяет память на запрос.
   */
  forEachInCircle(
    x: number,
    y: number,
    radiusM: number,
    visitor: SpatialNeighborVisitor,
  ): number {
    if (!isSupportedNumber(x) || !isSupportedNumber(y)) {
      throw new RangeError('Координаты центра поиска должны быть конечными числами')
    }
    const radius = validateRadius(radiusM)
    return this.queryCircle(x, y, radius, -1, visitor)
  }

  private queryCircle(
    x: number,
    y: number,
    radius: number,
    excludedAgent: number,
    visitor: SpatialNeighborVisitor,
  ): number {
    if (this.activeCountValue === 0) return 0

    const radiusSquared = radius * radius
    const minColumn = this.columnForCoordinate(x - radius)
    const maxColumn = this.columnForCoordinate(x + radius)
    const minRow = this.rowForCoordinate(y - radius)
    const maxRow = this.rowForCoordinate(y + radius)
    const {
      columns,
      cellStart,
      sortedAgents,
      positionX,
      positionY,
    } = this

    let visited = 0
    for (let row = minRow; row <= maxRow; row += 1) {
      const rowOffset = row * columns
      for (let column = minColumn; column <= maxColumn; column += 1) {
        const cell = rowOffset + column
        const start = cellStart[cell]!
        const end = cellStart[cell + 1]!
        for (let position = start; position < end; position += 1) {
          const candidate = sortedAgents[position]!
          if (candidate === excludedAgent) continue
          const candidateX = positionX[candidate]!
          const candidateY = positionY[candidate]!
          const deltaX = candidateX - x
          const deltaY = candidateY - y
          const distanceSquared = deltaX * deltaX + deltaY * deltaY
          if (
            !isWithinCircle(
              candidateX,
              candidateY,
              x,
              y,
              radius,
              radiusSquared,
              distanceSquared,
            )
          ) {
            continue
          }
          visited += 1
          if (visitor(candidate, deltaX, deltaY, distanceSquared) === false) {
            return visited
          }
        }
      }
    }
    return visited
  }

  private ensureStagingCapacity(required: number): void {
    if (required <= this.stagingCapacity) return
    const capacity = Math.max(
      MIN_CAPACITY,
      required,
      this.stagingCapacity * 2,
    )
    if (capacity > MAX_ARRAY_LENGTH) {
      throw new RangeError('Слишком большое число агентов для пространственного индекса')
    }
    const stagedX = new Float64Array(capacity)
    const stagedY = new Float64Array(capacity)
    const stagedActive = new Uint8Array(capacity)
    this.stagedX = stagedX
    this.stagedY = stagedY
    this.stagedActive = stagedActive
    this.stagingCapacity = capacity
  }

  private ensureCapacity(required: number): void {
    if (required <= this.agentCapacity) return
    const capacity = Math.max(
      MIN_CAPACITY,
      required,
      this.agentCapacity * 2,
    )
    if (capacity > MAX_ARRAY_LENGTH) {
      throw new RangeError('Слишком большое число агентов для пространственного индекса')
    }
    const positionX = new Float64Array(capacity)
    const positionY = new Float64Array(capacity)
    const active = new Uint8Array(capacity)
    const agentCell = new Int32Array(capacity)
    const sortedAgents = new Int32Array(capacity)
    this.positionX = positionX
    this.positionY = positionY
    this.active = active
    this.agentCell = agentCell
    this.sortedAgents = sortedAgents
    this.agentCapacity = capacity
  }

  private columnForCoordinate(x: number): number {
    return clampCellCoordinate(
      Math.floor((x - this.bounds.x) / this.cellSizeM),
      this.columns,
    )
  }

  private rowForCoordinate(y: number): number {
    return clampCellCoordinate(
      Math.floor((y - this.bounds.y) / this.cellSizeM),
      this.rows,
    )
  }
}

function validateRadius(radiusM: number): number {
  if (!isSupportedNumber(radiusM) || radiusM < 0) {
    throw new RangeError(
      'Радиус поиска должен быть неотрицательным конечным числом',
    )
  }
  return radiusM
}

function clampCellCoordinate(coordinate: number, cellCount: number): number {
  if (coordinate <= 0) return 0
  if (coordinate >= cellCount) return cellCount - 1
  return coordinate
}

interface DyadicNumber {
  mantissa: bigint
  exponent: number
}

const exactDoubleBuffer = new ArrayBuffer(8)
const exactDoubleView = new DataView(exactDoubleBuffer)

function decomposeDyadic(value: number): DyadicNumber {
  if (value === 0) return { mantissa: 0n, exponent: 0 }
  exactDoubleView.setFloat64(0, value, false)
  const bits = exactDoubleView.getBigUint64(0, false)
  const sign = bits >> 63n ? -1n : 1n
  const exponentBits = Number((bits >> 52n) & 0x7ffn)
  const fraction = bits & ((1n << 52n) - 1n)
  if (exponentBits === 0) {
    return { mantissa: sign * fraction, exponent: -1074 }
  }
  return {
    mantissa: sign * (fraction | (1n << 52n)),
    exponent: exponentBits - 1023 - 52,
  }
}

function exactSquaredDistanceDifference(
  pointX: number,
  pointY: number,
  centerX: number,
  centerY: number,
  radius: number,
): bigint {
  const values = [pointX, pointY, centerX, centerY, radius].map(decomposeDyadic)
  let minimumExponent = 0
  for (const value of values) {
    if (
      value.mantissa !== 0n &&
      value.exponent < minimumExponent
    ) {
      minimumExponent = value.exponent
    }
  }
  const scaled = values.map(
    (value) => value.mantissa << BigInt(value.exponent - minimumExponent),
  )
  const [pointXScaled, pointYScaled, centerXScaled, centerYScaled, radiusScaled] =
    scaled as [bigint, bigint, bigint, bigint, bigint]
  const deltaX = pointXScaled - centerXScaled
  const deltaY = pointYScaled - centerYScaled
  return deltaX * deltaX + deltaY * deltaY - radiusScaled * radiusScaled
}

function isWithinCircle(
  pointX: number,
  pointY: number,
  centerX: number,
  centerY: number,
  radius: number,
  radiusSquared: number,
  distanceSquared: number,
): boolean {
  if (radius === 0) {
    return pointX === centerX && pointY === centerY
  }
  const scale = distanceSquared + radiusSquared
  const tolerance =
    scale * CIRCLE_FAST_PATH_RELATIVE_TOLERANCE +
    CIRCLE_FAST_PATH_ABSOLUTE_TOLERANCE
  const difference = distanceSquared - radiusSquared
  if (difference < -tolerance) return true
  if (difference > tolerance) return false
  return (
    exactSquaredDistanceDifference(pointX, pointY, centerX, centerY, radius) <=
    0n
  )
}
