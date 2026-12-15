import { describe, expect, it } from 'vitest'
import type {
  SimulationLaunchInput,
  SimulationStepHooks,
} from '@/engine/core'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { AnalyticsSchema } from '@/models/analytics'
import { parseExchangeDocument } from '@/models/documents'
import { tryParseLocalDateTime } from '@/models/time'
import {
  SIMULATION_PROTOCOL_VERSION,
  type ControllerToWorkerMessage,
  type WorkerToControllerMessage,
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

const ZONE_PERIOD = {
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

function cloneMessage<T>(message: T, transferables?: Transferable[]): T {
  if (transferables && transferables.length > 0) {
    return structuredClone(message, { transfer: transferables })
  }
  return structuredClone(message)
}

function analyticsZone(
  id: string,
  rect: { x: number; y: number; width: number; height: number },
): ZoneAnalyticsConfig {
  return {
    id,
    name: id,
    rect,
    observationWindow: { from: ZONE_PERIOD.start, to: ZONE_PERIOD.end },
  }
}

function movingAnalyticsInput(
  zones: readonly ZoneAnalyticsConfig[],
  renderEnabled: boolean,
): SimulationLaunchInput {
  return makeSmallLaunchInput({
    period: ZONE_PERIOD,
    renderEnabled,
    members: [
      {
        id: 'agent-1',
        fullName: 'Агент',
        radiusM: 0.25,
        maxSpeedMps: 1,
        accelerationMps2: 10,
      },
    ],
    settings: { stepFrequencyHz: 2, seed: 77 },
    zones,
  })
}

class ManualWorkerBridge implements SimulationWorkerLike {
  readonly timer = new ManualTimer()
  readonly runtime: SimulationWorkerRuntime
  readonly sent: ControllerToWorkerMessage[] = []
  readonly received: WorkerToControllerMessage[] = []
  private readonly messageListeners: Set<(event: MessageEvent) => void> =
    new Set()

  constructor(
    options: Omit<SimulationWorkerRuntimeOptions, 'timer'> = {},
    hooks?: SimulationStepHooks,
  ) {
    this.runtime = new SimulationWorkerRuntime({
      postMessage: (message, transferables) => {
        const cloned = cloneMessage(message, transferables)
        this.received.push(cloned)
        for (const listener of [...this.messageListeners]) {
          listener({ data: cloned } as MessageEvent)
        }
      },
      options: { timer: this.timer, ...options },
      ...(hooks !== undefined ? { hooks } : {}),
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

it('передаёт статистику только по запросу на паузе и после завершения', async () => {
  const worker = new ManualWorkerBridge()
  const controller = new SimulationController({ worker })
  await expect(controller.requestResearchReport()).rejects.toThrow('Нет активного запуска')
  await controller.launch(movingAnalyticsInput([], true))
  worker.timer.advance(0)
  await expect(controller.requestResearchReport()).rejects.toThrow('на паузе')
  worker.timer.advance(5000)
  await controller.pause()
  expect(worker.received.some(message => 'researchReport' in message)).toBe(false)
  const paused = await controller.requestResearchReport()
  expect(paused.summary.arrivedCount).toBe(1)
  await controller.reset()
  expect((await controller.requestResearchReport()).summary.arrivedCount).toBe(0)
  await controller.launch(movingAnalyticsInput([], false))
  worker.timer.advance(0)
  expect(controller.status).toBe('completed')
  const completed = await controller.requestResearchReport()
  expect(completed.trips).toEqual(paused.trips)
  expect(completed.modelTimeMs).toBeGreaterThan(paused.modelTimeMs)
  controller.dispose()
})

describe('зоны аналитики в Worker и контроллере', () => {
  it('наблюдает вне→внутри→вне за первые два шага через Worker и отдаёт отчёт на паузе', () => {
    const zones = [
      analyticsZone('left', { x: 0.75, y: 1, width: 0.5, height: 2 }),
      analyticsZone('right', { x: 1.25, y: 1, width: 0.5, height: 2 }),
      analyticsZone('visit', { x: 1.25, y: 1, width: 0.5, height: 2 }),
      analyticsZone('broad', { x: 0, y: 0, width: 12, height: 8 }),
    ]
    const timer = new ManualTimer()
    const messages: WorkerToControllerMessage[] = []
    const runtime = new SimulationWorkerRuntime({
      postMessage: (message) => messages.push(cloneMessage(message)),
      options: {
        timer,
        maxInFlightSnapshots: 100,
        snapshotIntervalMs: 0,
      },
    })
    const send = (
      kind: string,
      requestId: string,
      fields: Record<string, unknown> = {},
    ) => {
      runtime.handleMessage({
        protocolVersion: SIMULATION_PROTOCOL_VERSION,
        kind,
        runId: 'run-zones',
        requestId,
        ...fields,
      })
    }
    send('launch', 'launch-zones', {
      input: movingAnalyticsInput(zones, true),
    })
    timer.advance(0)
    const initialAnalytics = messages.filter(
      (message) => message.kind === 'zoneAnalytics',
    )
    expect(initialAnalytics).toHaveLength(1)
    if (initialAnalytics[0]?.kind === 'zoneAnalytics') {
      expect(initialAnalytics[0].zones.map((zone) => zone.id)).toEqual([
        'left',
        'right',
        'visit',
        'broad',
      ])
      expect(initialAnalytics[0].summaries[0]?.observedDurationS).toBe(0)
    }

    timer.advance(500)
    timer.advance(500)
    // Пока идёт расчёт, тяжёлые сводки с длительностями не публикуются.
    expect(
      messages.filter((message) => message.kind === 'zoneAnalytics'),
    ).toHaveLength(1)

    send('pause', 'pause-zones')
    const analyticsMessages = messages.filter(
      (message) => message.kind === 'zoneAnalytics',
    )
    expect(analyticsMessages).toHaveLength(2)
    const pausedAnalytics = analyticsMessages[1]!
    if (pausedAnalytics.kind !== 'zoneAnalytics') return
    expect(pausedAnalytics.status).toBe('paused')
    expect(pausedAnalytics.modelTimeMs).toBe(
      tryParseLocalDateTime(ZONE_PERIOD.start)! + 1000,
    )
    const summaries = new Map(
      pausedAnalytics.summaries.map((summary) => [summary.config.id, summary]),
    )
    expect(summaries.get('left')?.metrics).toMatchObject({
      entrances: 0,
      exits: 1,
      completedVisits: 0,
    })
    expect(summaries.get('right')?.metrics).toMatchObject({
      entrances: 1,
      exits: 1,
      completedVisits: 1,
      completedVisitDurationsS: [0.5],
    })
    expect(summaries.get('visit')?.metrics).toMatchObject({
      entrances: 1,
      exits: 1,
      completedVisits: 1,
      completedVisitDurationsS: [0.5],
    })
    expect(summaries.get('broad')?.observedDurationS).toBe(1)

    send('requestAnalytics', 'analytics-1')
    send('requestAnalyticsReport', 'report-1', {
      meta: { id: 'analytics-1', name: 'Отчёт' },
    })
    const reportMessage = messages.find(
      (message) =>
        message.kind === 'analyticsReport' &&
        message.requestId === 'report-1',
    )
    expect(reportMessage).toBeDefined()
    if (!reportMessage || reportMessage.kind !== 'analyticsReport') return
    expect(() => AnalyticsSchema.parse(reportMessage.report)).not.toThrow()
    expect(reportMessage.report.id).toBe('analytics-1')
    expect(reportMessage.report.period).toEqual(ZONE_PERIOD)
    expect(reportMessage.report.zones).toHaveLength(4)
    const parsed = parseExchangeDocument(reportMessage.json)
    expect(parsed.ok).toBe(true)
    expect(reportMessage.json).not.toContain('averageVisitDurationS')
    expect(reportMessage.json).not.toMatch(/series|samples|timeline/i)
    runtime.dispose()
  })

  it('разрешает правку и удаление только на паузе, изолирует runId и очищает зоны при reset/launch', async () => {
    const worker = new ManualWorkerBridge({
      maxInFlightSnapshots: 100,
      snapshotIntervalMs: 0,
    })
    const controller = new SimulationController({ worker })
    const zoneA = analyticsZone('zone-a', { x: 0, y: 0, width: 12, height: 8 })
    const zoneB = analyticsZone('zone-b', { x: 0, y: 0, width: 12, height: 8 })
    const launched = await controller.launch(
      movingAnalyticsInput([zoneA, zoneB], true),
    )
    expect(launched.ok).toBe(true)
    if (!launched.ok) return
    worker.timer.advance(0)
    expect(controller.status).toBe('running')
    expect(controller.getState().analytics?.zones).toHaveLength(2)
    expect(controller.getAnalyticsSummaries()).toHaveLength(2)

    const runningEdit = await controller.upsertZone({
      ...zoneA,
      name: 'Нельзя на ходу',
    })
    expect(runningEdit).toMatchObject({
      ok: false,
      code: 'NOT_PAUSED',
      status: 'running',
    })
    expect(controller.getState().analytics?.zones[0]?.name).toBe('zone-a')
    const runningAnalytics = await controller.requestAnalytics()
    expect(runningAnalytics).toMatchObject({
      ok: false,
      code: 'NOT_PAUSED',
      status: 'running',
    })
    const runningReport = await controller.getAnalyticsReport()
    expect(runningReport).toMatchObject({
      ok: false,
      code: 'NOT_PAUSED',
      status: 'running',
    })

    worker.timer.advance(500)
    const paused = await controller.pause()
    expect(paused).toMatchObject({ ok: true, status: 'paused' })
    const pausedSummaries = new Map(
      controller
        .getAnalyticsSummaries()
        .map((summary) => [summary.config.id, summary]),
    )
    expect(pausedSummaries.get('zone-a')?.observedDurationS).toBe(0.5)
    expect(pausedSummaries.get('zone-b')?.observedDurationS).toBe(0.5)

    const updatedA: ZoneAnalyticsConfig = {
      ...zoneA,
      name: 'Изменённая A',
      rect: { x: 0, y: 0, width: 6, height: 8 },
    }
    const update = await controller.upsertZone(updatedA)
    expect(update).toMatchObject({ ok: true, status: 'paused' })
    const afterUpdate = new Map(
      controller
        .getAnalyticsSummaries()
        .map((summary) => [summary.config.id, summary]),
    )
    expect(afterUpdate.get('zone-a')?.config).toEqual(updatedA)
    expect(afterUpdate.get('zone-a')?.observedDurationS).toBe(0)
    expect(afterUpdate.get('zone-a')?.metrics.completedVisits).toBe(0)
    expect(afterUpdate.get('zone-b')).toEqual(pausedSummaries.get('zone-b'))

    const missing = await controller.deleteZone('missing-zone')
    expect(missing).toMatchObject({
      ok: false,
      code: 'ZONE_NOT_FOUND',
      status: 'paused',
    })
    const remove = await controller.deleteZone('zone-b')
    expect(remove).toMatchObject({ ok: true, status: 'paused' })
    expect(controller.getAnalyticsZones().map((zone) => zone.id)).toEqual([
      'zone-a',
    ])

    const editedPaused = controller.getAnalyticsSummaries()[0]!
    const reset = await controller.reset()
    expect(reset).toMatchObject({ ok: true, status: 'paused' })
    const resetSummary = controller.getAnalyticsSummaries()[0]!
    expect(resetSummary.config).toEqual(updatedA)
    expect(resetSummary.observedDurationS).toBe(0)
    expect(resetSummary.metrics).toEqual({
      averageDensity: 0,
      peakDensity: 0,
      completedVisits: 0,
      completedVisitDurationsS: [],
      entrances: 0,
      exits: 0,
      averageSpeedMps: 0,
    })
    expect(editedPaused.config).toEqual(updatedA)

    // Устаревшее сообщение аналитики другого запуска игнорируется.
    const beforeStale = controller.getState().analytics
    worker.emitRaw({
      protocolVersion: SIMULATION_PROTOCOL_VERSION,
      kind: 'zoneAnalytics',
      runId: 'stale-run',
      status: 'paused',
      modelTimeMs: 1,
      zones: [zoneB],
      summaries: [],
    })
    expect(controller.getState().analytics).toBe(beforeStale)

    const relaunched = await controller.launch(
      movingAnalyticsInput(
        [analyticsZone('fresh', { x: 1, y: 1, width: 1, height: 1 })],
        true,
      ),
    )
    expect(relaunched.ok).toBe(true)
    expect(controller.getState().analytics).toBeNull()
    worker.timer.advance(0)
    expect(controller.getAnalyticsZones().map((zone) => zone.id)).toEqual([
      'fresh',
    ])
    expect(controller.getAnalyticsSummaries()[0]?.observedDurationS).toBe(0)
    controller.dispose()
  })

  it('публикует итоговую аналитику и отдаёт отчёт после завершения в обоих режимах', async () => {
    const zones = [
      analyticsZone('left', { x: 0.75, y: 1, width: 0.5, height: 2 }),
      analyticsZone('right', { x: 1.25, y: 1, width: 0.5, height: 2 }),
      analyticsZone('visit', { x: 1.25, y: 1, width: 0.5, height: 2 }),
      analyticsZone('broad', { x: 0, y: 0, width: 12, height: 8 }),
    ]
    const run = async (renderEnabled: boolean) => {
      const worker = new ManualWorkerBridge({
        maxInFlightSnapshots: 100,
        snapshotIntervalMs: 0,
      })
      const controller = new SimulationController({ worker })
      const launched = await controller.launch(
        movingAnalyticsInput(zones, renderEnabled),
      )
      expect(launched.ok).toBe(true)
      if (!launched.ok) return null
      worker.timer.advance(0)
      if (renderEnabled) {
        const speed = await controller.setSpeed(60)
        expect(speed.ok).toBe(true)
        worker.timer.advance(1200)
      } else {
        worker.timer.advance(0)
      }
      expect(controller.status).toBe('completed')
      const finalSummariesMessages = worker.received.filter(
        (message) =>
          message.kind === 'zoneAnalytics' &&
          message.status === 'completed',
      )
      expect(finalSummariesMessages.length).toBeGreaterThanOrEqual(1)
      expect(controller.getState().analytics?.status).toBe('completed')
      const visitSummary = controller
        .getAnalyticsSummaries()
        .find((summary) => summary.config.id === 'visit')
      expect(visitSummary?.metrics).toMatchObject({
        entrances: 1,
        exits: 1,
        completedVisits: 1,
        completedVisitDurationsS: [0.5],
      })

      const deniedEdit = await controller.upsertZone({
        ...zones[0]!,
        name: 'Запрещено после завершения',
      })
      expect(deniedEdit).toMatchObject({
        ok: false,
        code: 'NOT_PAUSED',
        status: 'completed',
      })
      const deniedDelete = await controller.deleteZone('left')
      expect(deniedDelete).toMatchObject({
        ok: false,
        code: 'NOT_PAUSED',
        status: 'completed',
      })

      const summariesRequest = await controller.requestAnalytics()
      expect(summariesRequest).toMatchObject({
        ok: true,
        status: 'completed',
      })
      const report = await controller.getAnalyticsReport({
        id: 'final-report',
        name: 'Итоговая аналитика',
      })
      expect(report.ok).toBe(true)
      controller.dispose()
      if (!report.ok) return null
      expect(() => AnalyticsSchema.parse(report.report)).not.toThrow()
      const parsed = parseExchangeDocument(report.json)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) {
        expect(parsed.document.kind).toBe('analytics')
      }
      expect(report.report.zones).toHaveLength(zones.length)
      return {
        report: report.report,
        json: report.json,
      }
    }

    const visual = await run(true)
    const headless = await run(false)
    expect(visual).not.toBeNull()
    expect(headless).not.toBeNull()
    expect(headless?.report).toEqual(visual?.report)
    expect(headless?.json).toBe(visual?.json)
  })

  it('даёт одинаковый отчёт с рендером и без него на одном шаге паузы', async () => {
    const zones = [
      analyticsZone('broad', { x: 0, y: 0, width: 12, height: 8 }),
    ]
    const run = async (renderEnabled: boolean) => {
      let controller: SimulationController | null = null
      let pausePromise:
        | ReturnType<SimulationController['pause']>
        | undefined
      let paused = false
      const worker = new ManualWorkerBridge(
        {
          maxInFlightSnapshots: 100,
          snapshotIntervalMs: 0,
        },
        {
          onStep(observation) {
            if (
              observation.completedSteps === 2 &&
              !paused &&
              controller !== null
            ) {
              paused = true
              pausePromise = controller.pause()
            }
          },
        },
      )
      controller = new SimulationController({ worker })
      const launched = await controller.launch(
        movingAnalyticsInput(zones, renderEnabled),
      )
      expect(launched.ok).toBe(true)
      if (!launched.ok) return null
      if (renderEnabled) {
        worker.timer.advance(1600)
      } else {
        worker.timer.advance(0)
      }
      expect(pausePromise).toBeDefined()
      await pausePromise
      expect(controller.status).toBe('paused')
      expect(controller.getState().lastSnapshot?.step).toBe(2)
      const report = await controller.getAnalyticsReport({
        id: 'analytics-equal',
        name: 'Сравнение',
      })
      expect(report.ok).toBe(true)
      const snapshotMessages = worker.received.filter(
        (message) =>
          message.kind === 'snapshot' &&
          message.step > 0 &&
          message.status === 'running',
      )
      controller.dispose()
      return {
        report,
        snapshotMessages: snapshotMessages.length,
      }
    }
    const headless = await run(false)
    const rendered = await run(true)
    expect(headless?.snapshotMessages).toBe(0)
    expect(rendered?.snapshotMessages).toBeGreaterThan(0)
    expect(headless?.report.ok && rendered?.report.ok).toBe(true)
    if (headless?.report.ok && rendered?.report.ok) {
      expect(rendered.report.report).toEqual(headless.report.report)
      expect(rendered.report.json).toBe(headless.report.json)
    }
  })

  it('не публикует сводку с паузы как итоговую и учитывает вторую зону после продолжения', async () => {
    const zones = [
      analyticsZone('start-zone', {
        x: 0.5,
        y: 1,
        width: 1.5,
        height: 2,
      }),
      analyticsZone('far-zone', { x: 3, y: 1, width: 0.5, height: 2 }),
    ]
    let controller: SimulationController | null = null
    let pausePromise:
      | ReturnType<SimulationController['pause']>
      | undefined
    let paused = false
    const worker = new ManualWorkerBridge(
      { maxInFlightSnapshots: 100, snapshotIntervalMs: 0 },
      {
        onStep(observation) {
          if (
            observation.completedSteps === 1 &&
            !paused &&
            controller !== null
          ) {
            paused = true
            pausePromise = controller.pause()
          }
        },
      },
    )
    controller = new SimulationController({ worker })
    const launched = await controller.launch(
      movingAnalyticsInput(zones, false),
    )
    expect(launched.ok).toBe(true)
    worker.timer.advance(0)
    expect(pausePromise).toBeDefined()
    await pausePromise
    expect(controller.status).toBe('paused')
    expect(controller.getState().lastSnapshot?.step).toBe(1)
    const pausedSummaries = new Map(
      controller
        .getAnalyticsSummaries()
        .map((summary) => [summary.config.id, summary]),
    )
    expect(pausedSummaries.get('start-zone')?.observedDurationS).toBe(0.5)
    expect(pausedSummaries.get('far-zone')?.observedDurationS).toBe(0.5)
    expect(pausedSummaries.get('far-zone')?.metrics.entrances).toBe(0)
    expect(pausedSummaries.get('far-zone')?.metrics.peakDensity).toBe(0)
    const pausedReport = await controller.getAnalyticsReport({
      id: 'pause-report',
      name: 'Сводка на паузе',
    })
    expect(pausedReport.ok).toBe(true)
    if (!pausedReport.ok) return
    expect(pausedReport.report.zones[1]?.metrics.entrances).toBe(0)

    let completedSnapshotState: {
      readonly analyticsStatus: string | undefined
      readonly summariesCount: number
      readonly report: unknown
    } | null = null
    const unsubscribe = controller.subscribe((event) => {
      if (
        event.type === 'snapshot' &&
        event.message.status === 'completed' &&
        completedSnapshotState === null
      ) {
        const analytics = controller!.getState().analytics
        completedSnapshotState = {
          analyticsStatus: analytics?.status,
          summariesCount: analytics?.summaries.length ?? -1,
          report: controller!.getState().analyticsReport,
        }
      }
    })

    const resumed = await controller.resume()
    expect(resumed).toMatchObject({ ok: true, status: 'running' })
    worker.timer.advance(0)
    expect(controller.status).toBe('completed')
    expect(completedSnapshotState).not.toBeNull()
    // Снимок завершения не превращает старую сводку с паузы в итоговую.
    expect(completedSnapshotState).toEqual({
      analyticsStatus: 'completed',
      summariesCount: 0,
      report: null,
    })

    const finalAnalytics = controller.getState().analytics!
    expect(finalAnalytics.status).toBe('completed')
    expect(finalAnalytics.modelTimeMs).toBe(
      tryParseLocalDateTime(ZONE_PERIOD.end),
    )
    const finalSummaries = new Map(
      finalAnalytics.summaries.map((summary) => [
        summary.config.id,
        summary,
      ]),
    )
    expect(finalSummaries.get('far-zone')?.metrics).toMatchObject({
      entrances: 1,
      exits: 1,
      completedVisits: 1,
      completedVisitDurationsS: [0.5],
    })
    expect(finalSummaries.get('far-zone')?.observedDurationS).toBeGreaterThan(
      0,
    )
    const summariesRequest = await controller.requestAnalytics()
    expect(summariesRequest).toMatchObject({
      ok: true,
      status: 'completed',
    })
    const finalReport = await controller.getAnalyticsReport({
      id: 'final-report',
      name: 'Итоговая сводка',
    })
    expect(finalReport.ok).toBe(true)
    if (!finalReport.ok) return
    expect(finalReport.report.zones[1]?.metrics).toEqual(
      finalSummaries.get('far-zone')?.metrics,
    )
    const parsed = parseExchangeDocument(finalReport.json)
    expect(parsed.ok).toBe(true)
    if (parsed.ok && parsed.document.kind === 'analytics') {
      expect(parsed.document.data.zones[1]?.metrics).toEqual(
        finalSummaries.get('far-zone')?.metrics,
      )
    }
    // Отчёт с паузы остаётся отдельным валидным снимком прежнего времени.
    expect(pausedReport.report.zones[1]?.metrics.entrances).toBe(0)
    unsubscribe()
    controller.dispose()
  })
})
