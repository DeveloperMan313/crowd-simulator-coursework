import { describe, expect, it } from 'vitest'
import type { SimulationLaunchInput } from '@/engine/core'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { FlowFieldViewCache } from '@/engine/flow-field-view/store'
import { FlowFieldViewCache as CacheForTypes } from '@/engine/flow-field-view'
import type { FlowFieldViewSnapshot } from '@/engine/flow-field-view/types'
import type { MapEntity } from '@/models/map'
import type {
  ControllerToWorkerMessage,
  WorkerToControllerMessage,
} from './protocol'
import {
  SimulationWorkerRuntime,
  type SimulationWorkerRuntimeOptions,
  type SimulationWorkerTimer,
} from './simulation-worker'
import {
  SimulationController,
  type SimulationWorkerLike,
} from './simulation-controller'

class ManualTimer implements SimulationWorkerTimer {
  private nowMs = 0
  private nextId = 1
  private tasks = new Map<
    number,
    { readonly dueMs: number; readonly callback: () => void }
  >()

  setTimeout(
    callback: () => void,
    delayMs: number,
  ): ReturnType<typeof setTimeout> {
    const id = this.nextId
    this.nextId += 1
    this.tasks.set(id, {
      dueMs: this.nowMs + Math.max(0, delayMs),
      callback,
    })
    return id as unknown as ReturnType<typeof setTimeout>
  }

  clearTimeout(handle: ReturnType<typeof setTimeout>): void {
    this.tasks.delete(handle as unknown as number)
  }

  now(): number {
    return this.nowMs
  }

  advance(ms: number): void {
    const target = this.nowMs + Math.max(0, ms)
    for (let guard = 0; guard < 200_000; guard += 1) {
      let selectedId: number | null = null
      let selected:
        | { readonly dueMs: number; readonly callback: () => void }
        | null = null
      for (const [id, task] of this.tasks) {
        if (task.dueMs > target + 1e-9) continue
        if (
          !selected ||
          task.dueMs < selected.dueMs - 1e-12 ||
          (Math.abs(task.dueMs - selected.dueMs) <= 1e-12 &&
            id < (selectedId ?? Number.POSITIVE_INFINITY))
        ) {
          selected = task
          selectedId = id
        }
      }
      if (!selected || selectedId === null) break
      this.tasks.delete(selectedId)
      this.nowMs = Math.max(this.nowMs, selected.dueMs)
      selected.callback()
    }
    this.nowMs = Math.max(this.nowMs, target)
  }
}

function cloneMessage<T>(message: T, transferables?: Transferable[]): T {
  if (transferables && transferables.length > 0) {
    return structuredClone(message, { transfer: transferables })
  }
  return structuredClone(message)
}

class ManualWorkerBridge implements SimulationWorkerLike {
  readonly timer = new ManualTimer()
  readonly runtime: SimulationWorkerRuntime
  readonly sent: ControllerToWorkerMessage[] = []
  readonly received: WorkerToControllerMessage[] = []
  private readonly messageListeners = new Set<
    (event: MessageEvent) => void
  >()

  constructor(options: Omit<SimulationWorkerRuntimeOptions, 'timer'> = {}) {
    this.runtime = new SimulationWorkerRuntime({
      postMessage: (message, transferables) => {
        const cloned = cloneMessage(message, transferables)
        this.received.push(cloned)
        for (const listener of [...this.messageListeners]) {
          listener({ data: cloned } as MessageEvent)
        }
      },
      options: { timer: this.timer, ...options },
    })
  }

  postMessage(message: unknown): void {
    const command = message as ControllerToWorkerMessage
    this.sent.push(command)
    this.runtime.handleMessage(cloneMessage(command))
  }

  addEventListener(
    type: 'message' | 'error',
    listener: ((event: MessageEvent) => void) | ((event: ErrorEvent) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.add(listener as (event: MessageEvent) => void)
    }
  }

  terminate(): void {
    this.runtime.dispose()
  }

  emitRaw(message: WorkerToControllerMessage): void {
    const cloned = cloneMessage(message)
    for (const listener of [...this.messageListeners]) {
      listener({ data: cloned } as MessageEvent)
    }
  }
}

const PERIOD = {
  start: '2026-05-01T09:00',
  end: '2026-05-01T09:01',
}

function viewInput(map?: MapEntity): SimulationLaunchInput {
  const base = makeSmallLaunchInput({
    period: PERIOD,
    renderEnabled: true,
    settings: { stepFrequencyHz: 10, seed: 17 },
  })
  return map === undefined ? base : { ...base, map }
}

function flowFieldsMessages(
  messages: readonly WorkerToControllerMessage[],
  runId?: string,
): Array<WorkerToControllerMessage & { kind: 'flowFields' }> {
  return messages.filter(
    (message): message is WorkerToControllerMessage & { kind: 'flowFields' } =>
      message.kind === 'flowFields' &&
      (runId === undefined || message.runId === runId),
  )
}

function mapWithMovedRoom(map: MapEntity): MapEntity {
  const moved = structuredClone(map)
  const point = moved.points.find((item) => item.id === 'room-a')!
  point.position.x += 0.5
  return moved
}

describe('поля направлений в Worker и общем кэше', () => {
  it('публикует снимок один раз после подготовки и отдаёт поле по запросу без сбоя расчёта', async () => {
    const cache = new FlowFieldViewCache()
    const worker = new ManualWorkerBridge({
      maxInFlightSnapshots: 100,
      snapshotIntervalMs: 0,
    })
    const controller = new SimulationController({
      worker,
      flowFieldCache: cache,
    })
    const input = viewInput()
    const launched = await controller.launch(input)
    expect(launched.ok).toBe(true)
    worker.timer.advance(0)
    expect(controller.status).toBe('running')

    const published = flowFieldsMessages(worker.received, launched.ok ? launched.runId : '')
    expect(published).toHaveLength(1)
    const snapshot = published[0]!.snapshot
    expect(snapshot.version).toBe(1)
    expect(snapshot.mapId).toBe(input.map.id)
    expect(snapshot.complete).toBe(true)
    expect(snapshot.fields.map((field) => field.goalPointId)).toEqual([
      'room-a',
      'room-b',
    ])
    expect(
      snapshot.fields.every(
        (field) =>
          field.directions !== null &&
          ArrayBuffer.isView(field.directions) &&
          field.directions.byteLength === snapshot.grid.cellCount,
      ),
    ).toBe(true)
    expect(controller.getState().flowFields).toEqual(snapshot)
    const view = cache.getFlowFieldView(input.map, 'room-a')
    expect(view).not.toBeNull()
    expect(view).toBe(cache.getFlowFieldView(input.map, 'room-a'))
    expect(view?.directions.byteLength).toBe(snapshot.grid.cellCount)
    expect(view?.originX).toBe(input.map.bounds.x)
    expect(view?.originY).toBe(input.map.bounds.y)

    // Поля не передаются на каждом тике, а расчёт продолжает идти.
    worker.timer.advance(500)
    expect(flowFieldsMessages(worker.received, launched.ok ? launched.runId : ''))
      .toHaveLength(1)
    const finalSnapshot = controller.getState().lastSnapshot!
    expect(finalSnapshot.step).toBeGreaterThan(0)
    expect(Array.from(finalSnapshot.x).every(Number.isFinite)).toBe(true)
    expect(cache.getFlowFieldView(input.map, 'room-a')).toBe(view)

    const beforeOtherView = cache.getFlowFieldView(input.map, 'room-b')
    const requested = await controller.requestFlowField('room-b')
    expect(requested.ok).toBe(true)
    if (requested.ok) {
      expect(requested.field.goalPointId).toBe('room-b')
      expect(requested.field.directionsStatus).toBe('included')
      expect(requested.field.directions?.byteLength).toBe(
        snapshot.grid.cellCount,
      )
    }
    expect(cache.getFlowFieldView(input.map, 'room-a')).toBe(view)
    expect(cache.getFlowFieldView(input.map, 'room-b')).not.toBeNull()
    expect(beforeOtherView).not.toBeNull()
    const missing = await controller.requestFlowField('start')
    expect(missing).toMatchObject({
      ok: false,
      code: 'FLOW_FIELD_NOT_FOUND',
    })
    controller.dispose()
  })

  it('при превышении бюджета оставляет поля доступными для точечного запроса', async () => {
    const cache = new FlowFieldViewCache()
    const worker = new ManualWorkerBridge({
      maxInFlightSnapshots: 100,
      snapshotIntervalMs: 0,
      flowFieldSnapshotBudgetBytes: 2400,
    })
    const controller = new SimulationController({
      worker,
      flowFieldCache: cache,
    })
    const input = viewInput()
    const launched = await controller.launch(input)
    expect(launched.ok).toBe(true)
    worker.timer.advance(0)
    const published = flowFieldsMessages(worker.received)
    expect(published).toHaveLength(1)
    const snapshot = published[0]!.snapshot
    expect(snapshot.grid.cellCount).toBe(2400)
    expect(snapshot.budgetBytes).toBe(2400)
    expect(snapshot.includedBytes).toBeLessThanOrEqual(2400)
    expect(snapshot.complete).toBe(false)
    expect(snapshot.fields[0]).toMatchObject({
      goalPointId: 'room-a',
      directionsStatus: 'included',
    })
    expect(snapshot.fields[1]).toMatchObject({
      goalPointId: 'room-b',
      directionsStatus: 'deferred',
      directions: null,
    })
    expect(cache.getFlowFieldView(input.map, 'room-b')).toBeNull()
    expect(cache.getFlowFieldViewField(input.map, 'room-b')).toMatchObject({
      directionsStatus: 'deferred',
      directions: null,
    })

    const requested = await controller.requestFlowField('room-b')
    expect(requested.ok).toBe(true)
    if (!requested.ok) return
    expect(requested.field.directionsStatus).toBe('included')
    expect(requested.field.directions?.byteLength).toBe(2400)
    const view = cache.getFlowFieldView(input.map, 'room-b')
    expect(view).not.toBeNull()
    expect(view?.directions.byteLength).toBe(2400)
    expect(cache.current?.complete).toBe(true)

    // После точечной передачи основной расчёт и запросы продолжаются.
    worker.timer.advance(500)
    const stepSnapshot = controller.getState().lastSnapshot!
    expect(stepSnapshot.step).toBeGreaterThan(0)
    expect(Array.from(stepSnapshot.x).every(Number.isFinite)).toBe(true)
    const again = await controller.requestFlowField('room-b')
    expect(again.ok).toBe(true)
    controller.dispose()
  })

  it('не смешивает поля при новом запуске, отмене и запоздалых сообщениях', async () => {
    const cache = new FlowFieldViewCache()
    const worker = new ManualWorkerBridge({
      maxInFlightSnapshots: 100,
      snapshotIntervalMs: 0,
    })
    const controller = new SimulationController({
      worker,
      flowFieldCache: cache,
    })
    const input1 = viewInput()
    const first = await controller.launch(input1)
    expect(first.ok).toBe(true)
    worker.timer.advance(0)
    const snapshot1 = cache.current!
    expect(snapshot1.runId).toBe('run-1')
    expect(cache.getFlowFieldView(input1.map, 'room-a')).not.toBeNull()
    const oldMessage = flowFieldsMessages(worker.received, 'run-1')[0]!

    const map2 = mapWithMovedRoom(input1.map)
    const input2 = viewInput(map2)
    const second = await controller.launch(input2)
    expect(second.ok).toBe(true)
    // Новый запуск сразу инвалидирует прежний кэш.
    expect(cache.current).toBeNull()
    expect(controller.getState().flowFields).toBeNull()
    expect(cache.getFlowFieldView(input1.map, 'room-a')).toBeNull()
    // Запоздалый снимок старого runId игнорируется.
    worker.emitRaw(oldMessage)
    expect(controller.getState().flowFields).toBeNull()
    expect(cache.current).toBeNull()

    worker.timer.advance(0)
    const snapshot2 = cache.current!
    expect(snapshot2.runId).toBe('run-2')
    expect(cache.getFlowFieldView(map2, 'room-a')).not.toBeNull()
    expect(cache.getFlowFieldView(input1.map, 'room-a')).toBeNull()
    expect(flowFieldsMessages(worker.received, 'run-2')).toHaveLength(1)

    // Отмена подготовки не публикует поля и очищает кэш.
    const third = await controller.launch(viewInput())
    expect(third.ok).toBe(true)
    const cancelled = await controller.cancelPreparation()
    expect(cancelled).toMatchObject({ ok: true, status: 'cancelled' })
    expect(cache.current).toBeNull()
    expect(controller.getState().flowFields).toBeNull()
    worker.timer.advance(0)
    expect(flowFieldsMessages(worker.received, 'run-3')).toHaveLength(0)
    expect(controller.status).toBe('cancelled')
    controller.dispose()
  })

  it('экспортирует общий тип и класс кэша из index модуля', () => {
    const cache = new CacheForTypes()
    expect(cache).toBeInstanceOf(FlowFieldViewCache)
    const snapshot = null as FlowFieldViewSnapshot | null
    expect(snapshot).toBeNull()
  })
})
