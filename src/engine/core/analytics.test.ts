import { describe, expect, it } from 'vitest'
import { AnalyticsSchema } from '@/models/analytics'
import { parseExchangeDocument } from '@/models/documents'
import { createSimulationLaunchSnapshot } from './launch'
import { SimulationRun } from './simulation-run'
import { makeSmallLaunchInput } from './test-scene'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'

const PERIOD = {
  start: '2026-05-01T09:00',
  end: '2026-05-01T09:01',
}

function zone(
  id: string,
  rect: { x: number; y: number; width: number; height: number },
): ZoneAnalyticsConfig {
  return {
    id,
    name: id,
    rect,
    observationWindow: {
      from: PERIOD.start,
      to: PERIOD.end,
    },
  }
}

function prepareRun(run: SimulationRun): void {
  for (const _ of run.prepare()) {
    // Готовим поля, расписание, физику и начальный снимок зон.
  }
}

function makeMovingRun(zones: readonly ZoneAnalyticsConfig[]): SimulationRun {
  const result = createSimulationLaunchSnapshot(
    makeSmallLaunchInput({
      period: PERIOD,
      renderEnabled: false,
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
    }),
  )
  if (!result.ok) throw new Error('Запуск отклонён')
  const run = new SimulationRun(result.snapshot)
  prepareRun(run)
  return run
}

describe('интеграция зон в SimulationRun', () => {
  it('учитывает переход вне→внутри→вне на первых двух шагах из начального снимка', () => {
    const left = zone('left', { x: 0.75, y: 1, width: 0.5, height: 2 })
    const right = zone('right', { x: 1.25, y: 1, width: 0.5, height: 2 })
    const visit = zone('visit', { x: 1.25, y: 1, width: 0.5, height: 2 })
    const broad = zone('broad', { x: 0, y: 0, width: 12, height: 8 })
    const run = makeMovingRun([left, right, visit, broad])

    expect(run.getAnalyticsSummary('left')?.metrics).toMatchObject({
      entrances: 0,
      exits: 0,
      completedVisits: 0,
    })
    run.step()
    expect(run.captureStateSnapshot().state.x[0]).toBeCloseTo(1.5, 12)
    expect(run.getAnalyticsSummary('left')?.metrics).toMatchObject({
      entrances: 0,
      exits: 1,
      completedVisits: 0,
    })
    expect(run.getAnalyticsSummary('right')?.metrics).toMatchObject({
      entrances: 1,
      exits: 0,
      completedVisits: 0,
    })
    expect(run.getAnalyticsSummary('visit')?.metrics.entrances).toBe(1)

    run.step()
    expect(run.captureStateSnapshot().state.x[0]).toBeCloseTo(2, 12)
    expect(run.getAnalyticsSummary('right')?.metrics).toMatchObject({
      entrances: 1,
      exits: 1,
      completedVisits: 1,
      completedVisitDurationsS: [0.5],
    })
    expect(run.getAnalyticsSummary('visit')?.metrics).toMatchObject({
      entrances: 1,
      exits: 1,
      completedVisits: 1,
      completedVisitDurationsS: [0.5],
    })
    expect(run.getAnalyticsSummary('broad')?.metrics).toMatchObject({
      entrances: 0,
      exits: 0,
      completedVisits: 0,
    })
    expect(run.getAnalyticsSummary('broad')?.observedDurationS).toBe(1)
  })

  it('на паузе сбрасывает метрики только изменённой зоны и засевает её текущим снимком', () => {
    const left = zone('left', { x: 0.75, y: 1, width: 0.5, height: 2 })
    const changed = zone('changed', { x: 1.25, y: 1, width: 0.5, height: 2 })
    const keep = zone('keep', { x: 0, y: 0, width: 12, height: 8 })
    const run = makeMovingRun([left, changed, keep])
    run.step() // x = 1.5, changed и keep наблюдали первый шаг

    const keepBefore = run.getAnalyticsSummary('keep')!
    const newConfig = zone('changed', { x: 1.4, y: 1, width: 0.5, height: 2 })
    run.upsertAnalyticsZone(newConfig)

    expect(run.getAnalyticsSummary('changed')?.observedDurationS).toBe(0)
    expect(run.getAnalyticsSummary('changed')?.metrics.entrances).toBe(0)
    expect(run.getAnalyticsSummary('changed')?.config.rect).toEqual(
      newConfig.rect,
    )
    // Агент был внутри изменённой зоны на паузе: следующий шаг даёт выход без входа.
    expect(run.getAnalyticsSummary('left')?.metrics.exits).toBe(1)
    expect(run.getAnalyticsSummary('keep')).toEqual(keepBefore)

    run.upsertAnalyticsZone(
      zone('later', { x: 1.75, y: 1, width: 0.5, height: 2 }),
    )
    expect(run.getAnalyticsSummary('later')?.observedDurationS).toBe(0)
    expect(run.getAnalyticsSummary('keep')).toEqual(keepBefore)

    run.step() // x = 2.0
    expect(run.getAnalyticsSummary('changed')?.metrics).toMatchObject({
      entrances: 0,
      exits: 1,
      completedVisits: 0,
    })
    expect(run.getAnalyticsSummary('changed')?.observedDurationS).toBe(0.5)
    expect(run.getAnalyticsSummary('later')?.metrics).toMatchObject({
      entrances: 1,
      exits: 0,
    })
    expect(run.getAnalyticsSummary('left')?.metrics.exits).toBe(1)
    expect(run.getAnalyticsSummary('keep')?.observedDurationS).toBe(1)
  })

  it('reset запуска сбрасывает накопление всех зон, сохраняя их конфигурации и seed', () => {
    const left = zone('left', { x: 0.75, y: 1, width: 0.5, height: 2 })
    const keep = zone('keep', { x: 0, y: 0, width: 12, height: 8 })
    const run = makeMovingRun([left, keep])
    run.step()
    run.step()
    expect(run.getAnalyticsSummary('left')?.metrics.exits).toBe(1)
    expect(run.getAnalyticsSummary('keep')?.observedDurationS).toBe(1)

    run.reset()
    expect(run.captureStateSnapshot().step).toBe(0)
    const leftAfterReset = run.getAnalyticsSummary('left')!
    expect(leftAfterReset.config).toEqual(left)
    expect(leftAfterReset.metrics).toMatchObject({
      entrances: 0,
      exits: 0,
      completedVisits: 0,
      completedVisitDurationsS: [],
      averageDensity: 0,
      peakDensity: 0,
      averageSpeedMps: 0,
    })
    expect(leftAfterReset.observedDurationS).toBe(0)
    expect(run.getAnalyticsSummary('keep')?.observedDurationS).toBe(0)

    run.step()
    expect(run.getAnalyticsSummary('left')?.metrics.exits).toBe(1)
    expect(run.getAnalyticsSummary('keep')?.observedDurationS).toBe(0.5)
  })

  it('строит совместимый с v1 отчёт по текущим зонам без временных рядов', () => {
    const visit = zone('visit', { x: 1.25, y: 1, width: 0.5, height: 2 })
    const run = makeMovingRun([visit])
    run.step()
    run.step()
    const report = run.buildAnalyticsReport({ id: 'analytics-test', name: 'Отчёт' })
    expect(() => AnalyticsSchema.parse(report)).not.toThrow()
    expect(report.mapId).toBe('map-1')
    expect(report.period).toEqual(PERIOD)
    expect(report.zones[0]?.metrics.completedVisitDurationsS).toEqual([0.5])
    const exchange = {
      kind: 'analytics',
      version: 1,
      data: report,
    }
    const parsed = parseExchangeDocument(exchange)
    expect(parsed.ok).toBe(true)
    if (parsed.ok && parsed.document.kind === 'analytics') {
      expect(parsed.document.data.zones[0]?.metrics.completedVisits).toBe(1)
      expect(
        Object.keys(parsed.document.data.zones[0]!.metrics).sort(),
      ).toEqual([
        'averageDensity',
        'averageSpeedMps',
        'completedVisitDurationsS',
        'completedVisits',
        'entrances',
        'exits',
        'peakDensity',
      ])
    }
  })
})
