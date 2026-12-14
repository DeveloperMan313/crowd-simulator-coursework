import { describe, expect, it } from 'vitest'
import type { SimulationLaunchInput } from '@/engine/core'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { readCrowdrec } from '@/engine/recording'
import { tryParseLocalDateTime } from '@/models/time'
import {
  SIMULATION_PROTOCOL_VERSION,
  type WorkerToControllerMessage,
} from './protocol'
import {
  SimulationWorkerRuntime,
  type SimulationWorkerTimer,
} from './simulation-worker'

const PERIOD = {
  start: '2026-05-01T09:00',
  end: '2026-05-01T09:01',
}

class SteppingTimer implements SimulationWorkerTimer {
  nowMs = 0
  private nextId = 1
  private tasks = new Map<
    number,
    { readonly dueMs: number; readonly callback: () => void }
  >()
  scheduledCount = 0

  setTimeout(
    callback: () => void,
    delayMs: number,
  ): ReturnType<typeof setTimeout> {
    const id = this.nextId
    this.nextId += 1
    this.scheduledCount += 1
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

  runNext(): boolean {
    let selectedId: number | null = null
    let selected:
      | { readonly dueMs: number; readonly callback: () => void }
      | null = null
    for (const [id, task] of this.tasks) {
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
    if (!selected || selectedId === null) return false
    this.tasks.delete(selectedId)
    this.nowMs = Math.max(this.nowMs, selected.dueMs)
    selected.callback()
    return true
  }

  advance(ms: number): void {
    const target = this.nowMs + Math.max(0, ms)
    let guard = 0
    for (;;) {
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
      guard += 1
      if (guard > 200_000) throw new Error('Слишком много задач таймера')
    }
    this.nowMs = Math.max(this.nowMs, target)
  }
}

function zoneBroad(): ZoneAnalyticsConfig {
  return {
    id: 'broad',
    name: 'broad',
    rect: { x: 0, y: 0, width: 12, height: 8 },
    observationWindow: { from: PERIOD.start, to: PERIOD.end },
  }
}

function headlessInput(options: {
  readonly stepFrequencyHz: number
  readonly zones?: readonly ZoneAnalyticsConfig[]
  readonly recordingIntervalSeconds?: number
}): SimulationLaunchInput {
  return {
    ...makeSmallLaunchInput({
      period: PERIOD,
      renderEnabled: false,
      settings: { stepFrequencyHz: options.stepFrequencyHz, seed: 77 },
      ...(options.zones !== undefined ? { zones: options.zones } : {}),
    }),
    ...(options.recordingIntervalSeconds !== undefined
      ? { recordingIntervalSeconds: options.recordingIntervalSeconds }
      : {}),
  }
}

function sendCommand(
  runtime: SimulationWorkerRuntime,
  runId: string,
  kind: string,
  requestId: string,
  fields: Record<string, unknown> = {},
): void {
  runtime.handleMessage({
    protocolVersion: SIMULATION_PROTOCOL_VERSION,
    kind,
    runId,
    requestId,
    ...fields,
  })
}

describe('быстрый расчёт без рендера', () => {
  it('обрабатывает ограниченные порции с уступкой event loop, паузой, продолжением и сбросом', () => {
    const timer = new SteppingTimer()
    const messages: WorkerToControllerMessage[] = []
    let steps = 0
    const runtime = new SimulationWorkerRuntime({
      postMessage: (message) => messages.push(message),
      options: {
        timer,
        maxInFlightSnapshots: 100,
        snapshotIntervalMs: 0,
        maxStepsPerSlice: 7,
        maxPreparationStepsPerSlice: 1000,
      },
      hooks: {
        onStep() {
          steps += 1
        },
      },
    })
    sendCommand(runtime, 'run-1', 'launch', 'launch-1', {
      input: headlessInput({
        stepFrequencyHz: 10,
        zones: [zoneBroad()],
        recordingIntervalSeconds: 0.25,
      }),
    })
    expect(timer.runNext()).toBe(true)
    expect(runtime.currentStatus).toBe('running')
    expect(messages.some((message) => message.kind === 'prepared')).toBe(true)
    expect(steps).toBe(0)

    // Один тик таймера — одна ограниченная порция работы.
    expect(timer.runNext()).toBe(true)
    expect(steps).toBe(7)
    expect(runtime.currentStatus).toBe('running')
    expect(timer.nowMs).toBe(0)

    // Пауза обрабатывается между порциями и останавливает шаги.
    sendCommand(runtime, 'run-1', 'pause', 'pause-1')
    expect(runtime.currentStatus).toBe('paused')
    expect(timer.runNext()).toBe(false)
    expect(steps).toBe(7)
    sendCommand(runtime, 'run-1', 'requestSnapshot', 'pause-snap')
    const paused = [...messages]
      .reverse()
      .find(
        (message) =>
          message.kind === 'snapshot' && message.status === 'paused',
      )
    expect(paused?.kind === 'snapshot' && paused.step).toBe(7)

    sendCommand(runtime, 'run-1', 'requestAnalytics', 'analytics-paused')
    const analytics = [...messages]
      .reverse()
      .find((message) => message.kind === 'zoneAnalytics')
    expect(analytics?.kind).toBe('zoneAnalytics')
    if (analytics?.kind === 'zoneAnalytics') {
      expect(analytics.summaries[0]?.observedDurationS).toBeCloseTo(0.7, 9)
      expect(analytics.summaries[0]?.metrics.entrances).toBe(0)
    }

    // Продолжение идёт с прежнего шага и снова порциями.
    sendCommand(runtime, 'run-1', 'resume', 'resume-1')
    expect(runtime.currentStatus).toBe('running')
    expect(timer.runNext()).toBe(true)
    expect(steps).toBe(14)
    expect(timer.runNext()).toBe(true)
    expect(steps).toBe(21)

    sendCommand(runtime, 'run-1', 'reset', 'reset-1')
    expect(runtime.currentStatus).toBe('paused')
    expect(timer.runNext()).toBe(false)
    sendCommand(runtime, 'run-1', 'requestSnapshot', 'reset-snap')
    const resetSnapshot = [...messages]
      .reverse()
      .find(
        (message) =>
          message.kind === 'snapshot' && message.status === 'paused',
      )
    expect(resetSnapshot?.kind === 'snapshot' && resetSnapshot.step).toBe(0)
    sendCommand(runtime, 'run-1', 'resume', 'resume-2')
    expect(timer.runNext()).toBe(true)
    expect(steps).toBe(28)
    runtime.dispose()
  })

  it('завершает расчёт на фиксированных часах детерминированно по скорости, записи и аналитике', async () => {
    const run = async (speed: number) => {
      const timer = new SteppingTimer()
      const messages: WorkerToControllerMessage[] = []
      let exportResolve: ((message: WorkerToControllerMessage) => void) | null =
        null
      let recordingMessage: WorkerToControllerMessage | null = null
      const runtime = new SimulationWorkerRuntime({
        postMessage: (message) => {
          messages.push(message)
          if (message.kind === 'recordingExport') {
            recordingMessage = message
            if (exportResolve) {
              exportResolve(message)
              exportResolve = null
            }
          }
        },
        options: {
          timer,
          maxInFlightSnapshots: 100,
          snapshotIntervalMs: 0,
        },
      })
      sendCommand(runtime, 'run-det', 'launch', 'launch-det', {
        input: headlessInput({
          stepFrequencyHz: 10,
          zones: [zoneBroad()],
          recordingIntervalSeconds: 0.5,
        }),
      })
      sendCommand(runtime, 'run-det', 'setSpeed', 'speed-det', { speed })
      timer.advance(0)
      expect(timer.nowMs).toBe(0)
      expect(runtime.currentStatus).toBe('completed')
      const finalSnapshot = [...messages]
        .reverse()
        .find((message) => message.kind === 'snapshot')
      expect(finalSnapshot).toMatchObject({
        kind: 'snapshot',
        status: 'completed',
        step: 600,
      })
      expect(
        messages.filter(
          (message) =>
            message.kind === 'snapshot' &&
            message.status === 'running' &&
            message.step > 0,
        ),
      ).toHaveLength(0)

      sendCommand(runtime, 'run-det', 'exportRecording', 'export-det')
      if (recordingMessage === null) {
        recordingMessage = await new Promise<WorkerToControllerMessage>(
          (resolve) => {
            exportResolve = resolve
          },
        )
      }
      expect(recordingMessage).toMatchObject({
        kind: 'recordingExport',
        finalized: true,
        snapshotCount: expect.any(Number),
        intervalSeconds: 0.5,
      })
      if (recordingMessage.kind !== 'recordingExport') {
        throw new Error('Ожидался экспорт записи')
      }
      const recording = await readCrowdrec(
        new Uint8Array(recordingMessage.bytes),
      )
      const last = await recording.getSnapshot(recording.snapshotCount - 1)
      expect(last.kind).toBe('final')
      expect(last.modelTimeMs).toBe(tryParseLocalDateTime(PERIOD.end))
      const state = finalSnapshot?.kind === 'snapshot' ? finalSnapshot : null
      runtime.dispose()
      return {
        state: state
          ? {
              step: state.step,
              modelTimeMs: state.modelTimeMs,
              x: Array.from(state.x),
              y: Array.from(state.y),
              vx: Array.from(state.vx),
              vy: Array.from(state.vy),
              active: Array.from(state.active),
            }
          : null,
        bytes: Array.from(new Uint8Array(recordingMessage.bytes)),
      }
    }
    const slow = await run(0.25)
    const fast = await run(60)
    expect(slow.state).toEqual(fast.state)
    expect(slow.state?.step).toBe(600)
    expect(slow.bytes).toEqual(fast.bytes)
  })
})
