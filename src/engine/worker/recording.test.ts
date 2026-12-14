import { describe, expect, it } from 'vitest'
import type { SimulationLaunchInput } from '@/engine/core'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { readCrowdrec } from '@/engine/recording'
import { tryParseLocalDateTime } from '@/models/time'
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

const PERIOD = {
  start: '2026-05-01T09:00',
  end: '2026-05-01T09:01',
}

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
}

function launchInput(
  options: {
    readonly renderEnabled?: boolean
    readonly recordingIntervalSeconds?: number
    readonly zones?: readonly ZoneAnalyticsConfig[]
  } = {},
): SimulationLaunchInput {
  return {
    ...makeSmallLaunchInput({
      period: PERIOD,
      renderEnabled: options.renderEnabled ?? false,
      settings: { stepFrequencyHz: 2, seed: 42 },
      ...(options.zones !== undefined ? { zones: options.zones } : {}),
    }),
    ...(options.recordingIntervalSeconds !== undefined
      ? { recordingIntervalSeconds: options.recordingIntervalSeconds }
      : {}),
  }
}

async function flushMicrotasks(count = 20): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve()
  }
}

describe('запись .crowdrec в Worker и контроллере', () => {
  it('пишет без рендера, экспортирует на паузе и после завершения через transferable', async () => {
    const worker = new ManualWorkerBridge({
      maxInFlightSnapshots: 100,
      snapshotIntervalMs: 0,
    })
    const controller = new SimulationController({ worker })
    const launched = await controller.launch(
      launchInput({ recordingIntervalSeconds: 0.5 }),
    )
    expect(launched.ok).toBe(true)
    if (!launched.ok) return
    worker.timer.advance(0)
    expect(controller.status).toBe('running')
    expect(controller.getState().recordingIntervalSeconds).toBe(0.5)

    const premature = await controller.exportRecording()
    expect(premature).toMatchObject({
      ok: false,
      code: 'NOT_PAUSED_OR_COMPLETED',
      status: 'running',
    })

    worker.timer.advance(500)
    const paused = await controller.pause()
    expect(paused).toMatchObject({ ok: true, status: 'paused' })
    const savedBeforeReset = await controller.saveRecordingBeforeReset()
    expect(savedBeforeReset.ok).toBe(true)
    if (!savedBeforeReset.ok) return
    expect(savedBeforeReset.status).toBe('paused')
    expect(savedBeforeReset.finalized).toBe(false)
    expect(savedBeforeReset.intervalSeconds).toBe(0.5)
    expect(savedBeforeReset.bytes.byteLength).toBeGreaterThan(0)
    expect(
      Object.prototype.toString.call(savedBeforeReset.bytes),
    ).toBe('[object ArrayBuffer]')
    const pauseRecording = await readCrowdrec(
      new Uint8Array(savedBeforeReset.bytes),
    )
    expect(pauseRecording.finalized).toBe(false)
    expect(pauseRecording.intervalSeconds).toBe(0.5)
    expect(pauseRecording.snapshotCount).toBeGreaterThan(1)
    expect(pauseRecording.metadata.launch.renderEnabled).toBe(false)
    const initial = await pauseRecording.getSnapshot(0)
    expect(initial.kind).toBe('initial')
    expect(initial.step).toBe(0)
    expect(initial.modelTimeMs).toBe(tryParseLocalDateTime(PERIOD.start))

    const secondPauseExport = await controller.exportRecording()
    expect(secondPauseExport.ok).toBe(true)
    if (!secondPauseExport.ok) return
    expect(secondPauseExport.bytes).not.toBe(savedBeforeReset.bytes)
    expect(Array.from(new Uint8Array(secondPauseExport.bytes))).toEqual(
      Array.from(new Uint8Array(savedBeforeReset.bytes)),
    )

    await controller.setSpeed(60)
    const resumed = await controller.resume()
    expect(resumed.ok).toBe(true)
    worker.timer.advance(2000)
    expect(controller.status).toBe('completed')
    const finalExport = await controller.exportRecording()
    expect(finalExport.ok).toBe(true)
    if (!finalExport.ok) return
    expect(finalExport.status).toBe('completed')
    expect(finalExport.finalized).toBe(true)
    expect(finalExport.intervalSeconds).toBe(0.5)
    expect(finalExport.snapshotCount).toBeGreaterThan(
      savedBeforeReset.snapshotCount,
    )
    const finalRecording = await readCrowdrec(
      new Uint8Array(finalExport.bytes),
    )
    expect(finalRecording.finalized).toBe(true)
    const last = await finalRecording.getSnapshot(
      finalRecording.snapshotCount - 1,
    )
    expect(last.kind).toBe('final')
    expect(last.modelTimeMs).toBe(tryParseLocalDateTime(PERIOD.end))

    const runningSnapshots = worker.received.filter(
      (message) =>
        message.kind === 'snapshot' &&
        message.status === 'running' &&
        message.step > 1,
    )
    expect(runningSnapshots).toHaveLength(0)
    controller.dispose()
  })

  it('защищает запись при reset, повторном запуске и устаревшем экспорте', async () => {
    const worker = new ManualWorkerBridge({
      maxInFlightSnapshots: 100,
      snapshotIntervalMs: 0,
    })
    const controller = new SimulationController({ worker })
    const launched = await controller.launch(
      launchInput({ recordingIntervalSeconds: 0.5 }),
    )
    expect(launched.ok).toBe(true)
    if (!launched.ok) return
    worker.timer.advance(0)
    worker.timer.advance(500)
    await controller.pause()

    const beforeReset = await controller.exportRecording()
    expect(beforeReset.ok).toBe(true)
    if (!beforeReset.ok) return
    const beforeRecording = await readCrowdrec(
      new Uint8Array(beforeReset.bytes),
    )
    expect(beforeRecording.snapshotCount).toBeGreaterThan(1)

    // Экспорт, начатый до reset, не должен подменить новую запись.
    const pendingDuringReset = controller.exportRecording()
    const resetPromise = controller.reset()
    const [resetResult, staleResetExport] = await Promise.all([
      resetPromise,
      pendingDuringReset,
    ])
    expect(resetResult).toMatchObject({ ok: true, status: 'paused' })
    expect(staleResetExport).toMatchObject({
      ok: false,
      code: 'RECORDING_CHANGED',
    })
    await flushMicrotasks()
    const afterReset = await controller.exportRecording()
    expect(afterReset.ok).toBe(true)
    if (!afterReset.ok) return
    const resetRecording = await readCrowdrec(
      new Uint8Array(afterReset.bytes),
    )
    expect(resetRecording.snapshotCount).toBe(1)
    expect(resetRecording.finalized).toBe(false)
    const resetInitial = await resetRecording.getSnapshot(0)
    expect(resetInitial.step).toBe(0)
    expect(resetInitial.kind).toBe('initial')
    expect(resetInitial.modelTimeMs).toBe(tryParseLocalDateTime(PERIOD.start))

    // Новый запуск отменяет ожидающий экспорт старого runId и начинает запись заново.
    const pendingOldRun = controller.exportRecording()
    const relaunched = await controller.launch(
      launchInput({
        recordingIntervalSeconds: 2,
        zones: [
          {
            id: 'z1',
            name: 'z1',
            rect: { x: 0, y: 0, width: 2, height: 2 },
            observationWindow: {
              from: PERIOD.start,
              to: PERIOD.end,
            },
          },
        ],
      }),
    )
    expect(relaunched.ok).toBe(true)
    expect(await pendingOldRun).toMatchObject({
      ok: false,
      code: 'SUPERSEDED',
    })
    await flushMicrotasks()
    worker.timer.advance(0)
    expect(controller.getState().recordingIntervalSeconds).toBe(2)
    await controller.pause()
    const freshExport = await controller.exportRecording()
    expect(freshExport.ok).toBe(true)
    if (!freshExport.ok) return
    expect(freshExport.intervalSeconds).toBe(2)
    expect(freshExport.snapshotCount).toBe(1)
    expect(freshExport.finalized).toBe(false)
    const freshRecording = await readCrowdrec(
      new Uint8Array(freshExport.bytes),
    )
    expect(freshRecording.intervalSeconds).toBe(2)
    expect(freshRecording.snapshotCount).toBe(1)
    controller.dispose()
  })
})
