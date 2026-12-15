import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { createSimulationLaunchSnapshot, SimulationRun } from '@/engine/core'
import { parseExchangeDocument } from '@/models/documents'
import { widths } from './bottleneck-map'
import { createBottleneckMeter, makeBottleneck } from './bottleneck'

it('карты импортируются, состав фиксирован, стартовые диски не пересекаются', () => {
  const baseline = makeBottleneck(1)
  expect(() => makeBottleneck(0.85)).toThrow(RangeError)
  for (const width of widths) {
    const input = makeBottleneck(width)
    const { map } = input
    const json = readFileSync(`${import.meta.dirname}/../maps/${map.id}.json`, 'utf8')
    expect(parseExchangeDocument(json)).toEqual({
      ok: true, document: { kind: 'map', version: 1, data: map },
    })
    expect(input.groups).toEqual(baseline.groups)
    expect(map.points).toEqual(baseline.map.points)
    expect(map.obstacles[1]!.vertices[1]!.x - map.obstacles[0]!.vertices[1]!.x)
      .toBeCloseTo(width)
  }
  const starts = baseline.map.points.slice(0, -1)
  expect(starts).toHaveLength(60)
  starts.forEach(({ position: a }, i) => {
    for (const { position: b } of starts.slice(i + 1)) {
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.44)
    }
  })
})

it('интерполирует первое пересечение и использует N, а не N−1, как в табл. 2', () => {
  const meter = createBottleneckMeter(1)
  const x = new Float64Array(60).fill(2)
  const y = new Float64Array(60).fill(8.4)
  function observe(stepIndex: number) {
    meter.onStep({
      stepIndex, completedSteps: stepIndex + 1, dtSeconds: 1, seed: 0,
      timeStartMs: stepIndex * 1000, timeEndMs: (stepIndex + 1) * 1000,
      modelTimeMs: (stepIndex + 1) * 1000,
      state: { x, y, vx: new Float64Array(60), vy: new Float64Array(60) },
      activeMask: new Uint8Array(60).fill(1), goalPointIds: Array(60).fill('finish'),
      roomEvents: [], exitPlacements: [],
    })
  }
  observe(0)
  y[0] = 9.4
  observe(1)
  y.fill(9.4)
  y[0] = 8.4
  observe(2)
  y[0] = 9.4
  observe(3)
  const result = meter.result()
  expect(result.times[0]!.center).toBeCloseTo(1.5)
  expect(result.specificFlow).toBeCloseTo(60)
})

it('измеряет три сечения отдельно от двери, не экстраполирует неполный поток', () => {
  const launch = createSimulationLaunchSnapshot(makeBottleneck(1))
  if (!launch.ok) throw new Error(JSON.stringify(launch.validation))
  const meter = createBottleneckMeter(1)
  const run = new SimulationRun(launch.snapshot, { hooks: meter })
  Array.from(run.prepare())
  expect(run.captureStateSnapshot().goalPointIds).toEqual(Array(60).fill('finish'))
  for (let i = 0; i < 450; i++) run.step()
  const result = meter.result()
  expect(result.steps).toBe(450)
  expect(result.crossed).toBeGreaterThan(0)
  expect(result.missing.center.length).toBe(60 - result.crossed)
  expect(result.specificFlow).toBeNull()
  const first = result.times.find(t => t.door !== null)!
  expect(first.entrance).toBeLessThan(first.center!)
  expect(first.center).toBeLessThan(first.exit!)
  expect(first.exit).toBeLessThan(first.door!)
}, 30000)
