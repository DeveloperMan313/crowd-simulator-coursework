import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { createSimulationLaunchSnapshot } from '@/engine/core'
import { makeBottleneck } from './bottleneck'
import { campusLaunch } from './campus'
import type { Result } from './batch-worker'
import { plan, verify } from './record-plan'

const archive: Result[] = JSON.parse(gunzipSync(
  readFileSync('coursework/experiments/results/series.json.gz'),
).toString())

it('сопоставляет все эталоны по id и проверяет настройки до расчёта', () => {
  const jobs = plan([...archive].reverse())
  expect(jobs).toHaveLength(20)
  expect(jobs.slice(0, 3).map(j => j.scenario.id)).toEqual(['base', 'w10', 'k3'])
  for (const { scenario, expected } of jobs) {
    const result = scenario.kind === 'campus' ? { ok: true, snapshot: campusLaunch(scenario) } as const
      : createSimulationLaunchSnapshot(makeBottleneck(scenario.width))
    if (!result.ok) throw new Error(scenario.id)
    const launch = result.snapshot
    verify(launch.appliedSettings, expected.settings)
    expect(launch.groups.flatMap(g => g.members).every(m =>
      /^(Студент Номер|Пешеход) \d+$/.test(m.fullName))).toBe(true)
  }
})

it('не допускает отсутствующий или повторный эталон', () => {
  expect(() => plan(archive.slice(1))).toThrow('base')
  expect(() => plan([...archive, archive[0]!])).toThrow('base')
})

it('сверяет шаги, вложенные метрики и длины рядов без округления', () => {
  const expected = { steps: 30, times: [{ center: 1 }] }
  verify({ times: [{ center: 1 }], steps: 30 }, expected)
  expect(() => verify({ ...expected, steps: 29 }, expected)).toThrow('data.steps')
  expect(() => verify({ ...expected, times: [] }, expected)).toThrow('data.times')
  expect(() => verify({ ...expected, times: [{ center: 1.00001 }] }, expected))
    .toThrow('data.times.0.center')
})
