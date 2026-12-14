import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import { isSupportedNumber, isSupportedPoint } from '@/engine/geometry'
import {
  ExitPlacementWorkspace,
  type ExitPlacementOptions,
} from './exit-placement'

export interface RoomDefinition {
  readonly pointId: string
  readonly position: Vec2
  readonly capacity: number
  readonly throughput: number
}

export interface RoomServiceOptions {
  readonly exitPlacement?: ExitPlacementOptions
}

export interface RoomServiceInput {
  readonly map: MapEntity
  /** По умолчанию помещения берутся из точек карты с их capacity и throughput. */
  readonly rooms?: readonly RoomDefinition[]
  readonly options?: RoomServiceOptions
}

export interface RoomWorldSnapshot {
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly radiusM: ArrayLike<number>
  readonly active?: ArrayLike<boolean | number> | null
}

export interface RoomEntryRequest {
  readonly agentIndex: number
  readonly pointId: string
  readonly timeMs: number
  readonly x: number
  readonly y: number
  readonly radiusM: number
}

export type RoomEntryRequestStatus =
  | 'queued'
  | 'already-pending'
  | 'inside'
  | 'out-of-range'

export type RoomExitRequestStatus =
  | 'queued'
  | 'already-pending'
  | 'not-inside'

export type RoomEvent =
  | {
      readonly kind: 'entry'
      readonly pointId: string
      readonly agentIndex: number
      readonly timeMs: number
    }
  | {
      readonly kind: 'exit'
      readonly pointId: string
      readonly agentIndex: number
      readonly timeMs: number
      readonly x: number
      readonly y: number
    }

export interface RoomAdvanceResult {
  readonly timeMs: number
  readonly events: readonly RoomEvent[]
}

interface PendingRequest {
  readonly agentIndex: number
  readonly requestedAtMs: number
  readonly sequence: number
}

interface QueueState {
  items: PendingRequest[]
  head: number
}

interface RoomState {
  readonly definition: RoomDefinition
  readonly serviceIntervalMs: number
  readonly entryQueue: QueueState
  readonly exitQueue: QueueState
  occupancy: number
  availableAtMs: number
  exitBlockedAtMs: number | null
}

function createQueue(): QueueState {
  return { items: [], head: 0 }
}

function queueLength(queue: QueueState): number {
  return queue.items.length - queue.head
}

function queueHead(queue: QueueState): PendingRequest | undefined {
  return queue.items[queue.head]
}

function queuePushSorted(queue: QueueState, item: PendingRequest): void {
  let index = queue.items.length
  while (index > queue.head) {
    const previous = queue.items[index - 1]!
    if (
      previous.requestedAtMs < item.requestedAtMs ||
      (previous.requestedAtMs === item.requestedAtMs &&
        previous.sequence < item.sequence)
    ) {
      break
    }
    index -= 1
  }
  if (index === queue.items.length) {
    queue.items.push(item)
  } else {
    queue.items.splice(index, 0, item)
  }
}

function queueShift(queue: QueueState): PendingRequest | undefined {
  if (queue.head >= queue.items.length) {
    queue.items.length = 0
    queue.head = 0
    return undefined
  }
  const item = queue.items[queue.head]!
  queue.head += 1
  if (queue.head === queue.items.length) {
    queue.items.length = 0
    queue.head = 0
  } else if (queue.head >= 64 && queue.head * 2 >= queue.items.length) {
    queue.items = queue.items.slice(queue.head)
    queue.head = 0
  }
  return item
}

function queueRemoveAgent(queue: QueueState, agentIndex: number): boolean {
  for (let index = queue.head; index < queue.items.length; index += 1) {
    if (queue.items[index]!.agentIndex !== agentIndex) continue
    queue.items.splice(index, 1)
    if (queue.head >= queue.items.length) {
      queue.items.length = 0
      queue.head = 0
    }
    return true
  }
  return false
}

function queueAgentIds(queue: QueueState): number[] {
  const result: number[] = []
  for (let index = queue.head; index < queue.items.length; index += 1) {
    result.push(queue.items[index]!.agentIndex)
  }
  return result
}

function compareCodeUnits(first: string, second: string): number {
  if (first < second) return -1
  if (first > second) return 1
  return 0
}

function validateTimeMs(timeMs: number): void {
  if (!isSupportedNumber(timeMs)) {
    throw new RangeError('Модельное время должно быть конечным числом')
  }
}

function validateAgentIndex(agentIndex: number): void {
  if (!Number.isSafeInteger(agentIndex) || agentIndex < 0) {
    throw new RangeError('Индекс агента должен быть неотрицательным целым числом')
  }
}

function normalizeRoomDefinition(definition: RoomDefinition): RoomDefinition {
  if (!isSupportedPoint(definition.position)) {
    throw new RangeError(
      `Позиция двери помещения «${definition.pointId}» должна быть конечной`,
    )
  }
  if (
    !Number.isSafeInteger(definition.capacity) ||
    definition.capacity < 1
  ) {
    throw new RangeError('Вместимость помещения должна быть положительным целым числом')
  }
  if (!isSupportedNumber(definition.throughput) || definition.throughput <= 0) {
    throw new RangeError('Пропускная способность помещения должна быть положительным конечным числом')
  }
  return {
    pointId: definition.pointId,
    position: { x: definition.position.x, y: definition.position.y },
    capacity: definition.capacity,
    throughput: definition.throughput,
  }
}

/** Берёт параметры помещений из конкретных точек карты. */
export function createRoomDefinitionsFromMap(map: MapEntity): RoomDefinition[] {
  return map.points.map((point) =>
    normalizeRoomDefinition({
      pointId: point.id,
      position: point.position,
      capacity: point.room.capacity,
      throughput: point.room.throughput,
    }),
  )
}

/**
 * Детерминированное обслуживание виртуальных помещений.
 *
 * У каждого помещения один общий сервер с пропускной способностью
 * `throughput` чел/с (интервал `1 / throughput` на переход). Очереди входа и
 * выхода раздельны и FIFO; выход имеет приоритет. Вместимость проверяется по
 * фактическому числу находящихся внутри. Вход принимается только когда точка
 * двери попадает в круг агента его фактического радиуса. Выход выполняется
 * только при наличии безопасной позиции снаружи (стены, границы и соседи).
 */
export class RoomService {
  readonly map: MapEntity
  private readonly rooms = new Map<string, RoomState>()
  private readonly orderedRoomIds: string[]
  private readonly exitPlacementOptions: ExitPlacementOptions
  private readonly insideAgentRoom = new Map<number, string>()
  private readonly pendingEntryRoom = new Map<number, string>()
  private readonly pendingExitAgents = new Set<number>()
  private sequence = 0
  private lastAdvanceTimeMs: number | null = null

  constructor(input: RoomServiceInput) {
    this.map = input.map
    this.exitPlacementOptions = input.options?.exitPlacement ?? {}
    const definitions =
      input.rooms !== undefined
        ? input.rooms.map(normalizeRoomDefinition)
        : createRoomDefinitionsFromMap(input.map)
    const duplicateIds = new Set<string>()
    for (const definition of definitions) {
      if (this.rooms.has(definition.pointId)) {
        duplicateIds.add(definition.pointId)
        continue
      }
      this.rooms.set(definition.pointId, {
        definition,
        serviceIntervalMs: 1000 / definition.throughput,
        entryQueue: createQueue(),
        exitQueue: createQueue(),
        occupancy: 0,
        availableAtMs: Number.NEGATIVE_INFINITY,
        exitBlockedAtMs: null,
      })
    }
    if (duplicateIds.size > 0) {
      throw new RangeError(
        `Повторяющиеся идентификаторы помещений: ${[...duplicateIds].sort(compareCodeUnits).join(', ')}`,
      )
    }
    this.orderedRoomIds = [...this.rooms.keys()].sort(compareCodeUnits)
  }

  get roomIds(): readonly string[] {
    return this.orderedRoomIds
  }

  getOccupancy(pointId: string): number {
    return this.requireRoom(pointId).occupancy
  }

  getFreeCapacity(pointId: string): number {
    const room = this.requireRoom(pointId)
    return Math.max(0, room.definition.capacity - room.occupancy)
  }

  getInsidePointId(agentIndex: number): string | null {
    return this.insideAgentRoom.get(agentIndex) ?? null
  }

  isInside(agentIndex: number): boolean {
    return this.insideAgentRoom.has(agentIndex)
  }

  getQueuedEntryAgentIds(pointId: string): number[] {
    return queueAgentIds(this.requireRoom(pointId).entryQueue)
  }

  getQueuedExitAgentIds(pointId: string): number[] {
    return queueAgentIds(this.requireRoom(pointId).exitQueue)
  }

  /**
   * Оценка ожидания входа в секундах по текущим очередям, заполненности и
   * оставшемуся времени занятости общего сервера. Детерминирована.
   */
  estimateWaitSeconds(pointId: string, nowMs?: number): number {
    const room = this.requireRoom(pointId)
    const intervalSeconds = 1 / room.definition.throughput
    const pending =
      queueLength(room.entryQueue) +
      queueLength(room.exitQueue) +
      (room.occupancy >= room.definition.capacity ? 1 : 0)
    const queuedWait = pending * intervalSeconds
    let serverWait = 0
    if (
      nowMs !== undefined &&
      isSupportedNumber(nowMs) &&
      Number.isFinite(room.availableAtMs)
    ) {
      serverWait = Math.max(0, (room.availableAtMs - nowMs) / 1000)
    }
    return queuedWait + serverWait
  }

  /**
   * Регистрирует запрос входа, если точка двери попадает в круг агента
   * фактического радиуса. Запрос занимает место в FIFO-очереди входа.
   */
  requestEntry(request: RoomEntryRequest): RoomEntryRequestStatus {
    const {
      agentIndex,
      pointId,
      timeMs,
      x,
      y,
      radiusM,
    } = request
    validateAgentIndex(agentIndex)
    validateTimeMs(timeMs)
    const room = this.requireRoom(pointId)
    if (!isSupportedNumber(x) || !isSupportedNumber(y)) {
      throw new RangeError('Координаты агента должны быть конечными числами')
    }
    if (!isSupportedNumber(radiusM) || radiusM < 0) {
      throw new RangeError('Радиус агента должен быть неотрицательным конечным числом')
    }
    if (this.insideAgentRoom.has(agentIndex)) return 'inside'
    if (this.pendingEntryRoom.has(agentIndex)) return 'already-pending'
    const dx = room.definition.position.x - x
    const dy = room.definition.position.y - y
    if (dx * dx + dy * dy > radiusM * radiusM) return 'out-of-range'
    this.sequence += 1
    queuePushSorted(room.entryQueue, {
      agentIndex,
      requestedAtMs: timeMs,
      sequence: this.sequence,
    })
    this.pendingEntryRoom.set(agentIndex, pointId)
    return 'queued'
  }

  /** Снимает ожидающий запрос входа, например при смене цели расписания. */
  cancelEntry(agentIndex: number): boolean {
    const pointId = this.pendingEntryRoom.get(agentIndex)
    if (pointId === undefined) return false
    const room = this.rooms.get(pointId)
    if (room) queueRemoveAgent(room.entryQueue, agentIndex)
    this.pendingEntryRoom.delete(agentIndex)
    return true
  }

  /** Ставит запрос выхода в FIFO-очередь выхода для агента внутри помещения. */
  requestExit(agentIndex: number, timeMs: number): RoomExitRequestStatus {
    validateAgentIndex(agentIndex)
    validateTimeMs(timeMs)
    const pointId = this.insideAgentRoom.get(agentIndex)
    if (pointId === undefined) return 'not-inside'
    if (this.pendingExitAgents.has(agentIndex)) return 'already-pending'
    const room = this.rooms.get(pointId)!
    this.sequence += 1
    queuePushSorted(room.exitQueue, {
      agentIndex,
      requestedAtMs: timeMs,
      sequence: this.sequence,
    })
    this.pendingExitAgents.add(agentIndex)
    return 'queued'
  }

  /**
   * Обслуживает все помещения до момента `timeMs` включительно.
   * Снимок позиций и радиусов не изменяется; безопасные позиции выходов
   * возвращаются в событиях.
   */
  advance(timeMs: number, snapshot: RoomWorldSnapshot): RoomAdvanceResult {
    validateTimeMs(timeMs)
    if (this.lastAdvanceTimeMs !== null && timeMs < this.lastAdvanceTimeMs) {
      throw new RangeError('Время обслуживания помещений не может идти назад')
    }
    const count = snapshot.radiusM.length
    if (snapshot.x.length !== count || snapshot.y.length !== count) {
      throw new RangeError('Массивы снимка позиций и радиусов должны иметь одинаковую длину')
    }
    if (snapshot.active && snapshot.active.length < count) {
      throw new RangeError('Маска активности короче массива агентов')
    }
    let workspace: ExitPlacementWorkspace | null = null
    const getWorkspace = (): ExitPlacementWorkspace => {
      if (workspace) return workspace
      const effectiveActive = new Uint8Array(count)
      for (let index = 0; index < count; index += 1) {
        const active = !snapshot.active || Boolean(snapshot.active[index])
        effectiveActive[index] =
          active && !this.insideAgentRoom.has(index) ? 1 : 0
      }
      workspace = new ExitPlacementWorkspace(
        this.map,
        snapshot,
        effectiveActive,
        this.exitPlacementOptions,
      )
      return workspace
    }

    const events: RoomEvent[] = []
    for (const pointId of this.orderedRoomIds) {
      const room = this.rooms.get(pointId)!
      const { definition, serviceIntervalMs } = room
      while (true) {
        // Заявка входа действительна только пока дверь фактически попадает в
        // круг агента в актуальном снимке. Устаревшая заявка снимается без
        // расхода пропускной способности и не задерживает следующие.
        while (true) {
          const candidate = queueHead(room.entryQueue)
          if (!candidate || candidate.requestedAtMs > timeMs) break
          if (
            this.entryTouchesDoor(
              candidate.agentIndex,
              definition.position,
              snapshot,
            )
          ) {
            break
          }
          queueShift(room.entryQueue)
          this.pendingEntryRoom.delete(candidate.agentIndex)
        }
        const exitHead = queueHead(room.exitQueue)
        const entryHead = queueHead(room.entryQueue)
        if (!exitHead && !entryHead) break
        const exitFloor =
          room.exitBlockedAtMs !== null
            ? timeMs
            : Number.NEGATIVE_INFINITY
        let chosen: 'exit' | 'entry' | null = null
        let eventTime = Number.POSITIVE_INFINITY

        const exitReady =
          exitHead !== undefined && exitHead.requestedAtMs <= timeMs
        if (exitReady) {
          const exitTime = Math.max(
            room.availableAtMs,
            exitHead.requestedAtMs,
            exitFloor,
          )
          if (entryHead && room.occupancy < definition.capacity) {
            const entryTime = Math.max(
              room.availableAtMs,
              entryHead.requestedAtMs,
            )
            if (entryTime < exitHead.requestedAtMs && entryTime <= timeMs) {
              chosen = 'entry'
              eventTime = entryTime
            } else {
              chosen = 'exit'
              eventTime = exitTime
            }
          } else {
            chosen = 'exit'
            eventTime = exitTime
          }
        } else if (entryHead) {
          const entryTime = Math.max(
            room.availableAtMs,
            entryHead.requestedAtMs,
          )
          if (entryTime <= timeMs && room.occupancy < definition.capacity) {
            chosen = 'entry'
            eventTime = entryTime
          } else {
            break
          }
        } else {
          break
        }

        if (!chosen) break
        if (eventTime > timeMs) break

        if (chosen === 'exit') {
          if (!exitHead) break
          if (room.occupancy <= 0) {
            throw new Error(
              `Запрос выхода агента ${exitHead.agentIndex} при пустом помещении «${pointId}»`,
            )
          }
          const agentIndex = exitHead.agentIndex
          const radiusM = snapshot.radiusM[agentIndex]
          if (
            radiusM === undefined ||
            !isSupportedNumber(radiusM) ||
            radiusM < 0
          ) {
            throw new RangeError(
              `Радиус выходящего агента ${agentIndex} должен быть неотрицательным конечным числом`,
            )
          }
          const placement = getWorkspace().findSafePosition(
            agentIndex,
            definition.position,
            radiusM,
          )
          if (!placement) {
            room.exitBlockedAtMs = timeMs
            break
          }
          queueShift(room.exitQueue)
          room.occupancy -= 1
          this.insideAgentRoom.delete(agentIndex)
          this.pendingExitAgents.delete(agentIndex)
          getWorkspace().commitPlacement(
            agentIndex,
            placement.x,
            placement.y,
            radiusM,
          )
          room.availableAtMs = eventTime + serviceIntervalMs
          room.exitBlockedAtMs = null
          events.push({
            kind: 'exit',
            pointId,
            agentIndex,
            timeMs: eventTime,
            x: placement.x,
            y: placement.y,
          })
        } else {
          if (!entryHead) break
          if (room.occupancy >= definition.capacity) break
          const agentIndex = entryHead.agentIndex
          queueShift(room.entryQueue)
          room.occupancy += 1
          this.insideAgentRoom.set(agentIndex, pointId)
          this.pendingEntryRoom.delete(agentIndex)
          if (workspace) {
            (workspace as ExitPlacementWorkspace).markRemoved(agentIndex)
          }
          room.availableAtMs = eventTime + serviceIntervalMs
          events.push({
            kind: 'entry',
            pointId,
            agentIndex,
            timeMs: eventTime,
          })
        }
      }
    }

    this.lastAdvanceTimeMs = timeMs
    events.sort(
      (left, right) =>
        left.timeMs - right.timeMs ||
        compareCodeUnits(left.pointId, right.pointId) ||
        (left.kind === right.kind ? 0 : left.kind === 'exit' ? -1 : 1) ||
        left.agentIndex - right.agentIndex,
    )
    return { timeMs, events }
  }

  private entryTouchesDoor(
    agentIndex: number,
    doorPosition: Vec2,
    snapshot: RoomWorldSnapshot,
  ): boolean {
    if (this.insideAgentRoom.has(agentIndex)) return false
    if (agentIndex < 0 || agentIndex >= snapshot.radiusM.length) return false
    const radiusM = snapshot.radiusM[agentIndex]
    const px = snapshot.x[agentIndex]
    const py = snapshot.y[agentIndex]
    if (
      radiusM === undefined ||
      px === undefined ||
      py === undefined ||
      !isSupportedNumber(radiusM) ||
      radiusM < 0 ||
      !isSupportedNumber(px) ||
      !isSupportedNumber(py)
    ) {
      return false
    }
    const dx = doorPosition.x - px
    const dy = doorPosition.y - py
    return dx * dx + dy * dy <= radiusM * radiusM
  }

  private requireRoom(pointId: string): RoomState {
    const room = this.rooms.get(pointId)
    if (!room) {
      throw new RangeError(`Помещение «${pointId}» не найдено`)
    }
    return room
  }
}
