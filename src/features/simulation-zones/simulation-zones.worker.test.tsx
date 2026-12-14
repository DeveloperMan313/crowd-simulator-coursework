import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ZoneAnalyticsAccumulator,
  type ZoneAnalyticsConfig,
} from '@/engine/analytics'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import {
  SimulationWorkerRuntime,
  type SimulationWorkerTimer,
} from '@/engine/worker/simulation-worker'
import { SIMULATION_PROTOCOL_VERSION } from '@/engine/worker/protocol'
import { parseLocalDateTime } from '@/models/time'
import { ZonesPanel } from './zones-panel'

class ManualTimer implements SimulationWorkerTimer {
  private nowMs = 0
  private nextId = 1
  private readonly tasks = new Map<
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
    for (let guard = 0; guard < 100_000; guard += 1) {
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

const zone: ZoneAnalyticsConfig = {
  id: 'zone-1',
  name: 'Стартовая зона',
  rect: { x: 0, y: 0, width: 2, height: 4 },
  observationWindow: {
    from: '2026-05-01T09:00',
    to: '2026-05-01T09:01',
  },
}

afterEach(() => {
  cleanup()
})

describe('панель зон с одним воркером', () => {
  it('показывает показатели на паузе из накопителя, собранного хуком воркера', () => {
    const accumulator = new ZoneAnalyticsAccumulator({ zones: [zone] })
    const timer = new ManualTimer()
    const messages: Array<{ readonly kind: string }> = []
    const stepHook = accumulator.createStepHook()
    const boundaryMs = parseLocalDateTime('2026-05-01T09:00') + 3_000
    let runtime!: SimulationWorkerRuntime
    runtime = new SimulationWorkerRuntime({
      postMessage: (message) => {
        messages.push(message)
      },
      options: {
        timer,
        maxInFlightSnapshots: 100,
        snapshotIntervalMs: 0,
      },
      hooks: {
        onStep(observation) {
          stepHook.onStep?.(observation)
          if (
            observation.modelTimeMs >= boundaryMs &&
            runtime.currentStatus === 'running'
          ) {
            runtime.handleMessage({
              protocolVersion: SIMULATION_PROTOCOL_VERSION,
              kind: 'pause',
              runId: 'run-zones',
              requestId: 'pause-boundary',
            })
          }
        },
      },
    })

    runtime.handleMessage({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'launch',
      runId: 'run-zones',
      requestId: 'launch-zones',
      input: makeSmallLaunchInput({
        renderEnabled: false,
        settings: { stepFrequencyHz: 1 },
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    })
    timer.advance(0)
    expect(messages.some((message) => message.kind === 'prepared')).toBe(true)
    expect(runtime.currentStatus).toBe('paused')
    timer.advance(3_000)
    runtime.handleMessage({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'pause',
      runId: 'run-zones',
      requestId: 'pause-zones',
    })
    runtime.dispose()

    const summaries = accumulator.listZoneSummaries()
    expect(summaries).toHaveLength(1)
    expect(summaries[0]!.observedDurationS).toBe(3)

    const onExport = vi.fn()
    render(
      <ZonesPanel
        phase="paused"
        zones={[zone]}
        summaries={summaries}
        selectedZoneId="zone-1"
        mode="select"
        currentModelTimeMs={accumulator.currentModelTimeMs}
        onSelectZone={vi.fn()}
        onModeChange={vi.fn()}
        onUpdateZone={vi.fn()}
        onDeleteZone={vi.fn()}
        onExport={onExport}
      />,
    )
    const metrics = screen.getByTestId('zone-metrics')
    expect(metrics).toHaveTextContent('чел/м²')
    expect(metrics).toHaveTextContent('м/с')
    expect(metrics).toHaveTextContent('Среднее время посещения')
    expect(metrics).toHaveTextContent('3.00 с')

    fireEvent.click(screen.getByTestId('zones-export-button'))
    expect(onExport).toHaveBeenCalledTimes(1)
  })
})
