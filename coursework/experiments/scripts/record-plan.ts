import { cases, hz, type Scenario } from './batch-plan'
import type { Result } from './batch-worker'

const first = ['base', 'w10', 'k3']
const priority = (s: Scenario) => first.includes(s.id) ? first.indexOf(s.id)
  : s.kind === 'bottleneck' ? 3 : 4
export const order = [...cases].sort((a, b) => priority(a) - priority(b))

export function reference({ data }: Result) {
  const { steps, settings } = data
  if ('summary' in data) {
    return { steps, settings, summary: data.summary, crossings: data.crossings }
  }
  const { widthM, count, crossed, durationS, specificFlow, missing, times } = data
  return { steps, settings, widthM, count, crossed, durationS, specificFlow, missing, times }
}

export type Job = { scenario: Scenario; expected: ReturnType<typeof reference> }
export type Update = { progress: string } | { error: string } | { blob: Blob; frames: number }

export function plan(results: Result[]): Job[] {
  return order.map(scenario => {
    const matches = results.filter(r => r.scenario.id === scenario.id)
    if (matches.length !== 1) throw new Error(`Нет единственного эталона ${scenario.id}`)
    const expected = reference(matches[0]!)
    if (expected.settings.stepFrequencyHz !== hz || !Number.isSafeInteger(expected.steps)
      || expected.steps <= 0 || ('summary' in matches[0]!.data) !== (scenario.kind === 'campus')) {
      throw new Error(`Неверный эталон ${scenario.id}`)
    }
    return { scenario, expected }
  })
}

export function verify(actual: unknown, expected: unknown, path = 'data') {
  if (actual === expected) return
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object'
    && Array.isArray(actual) === Array.isArray(expected)
    && Object.keys(actual).length === Object.keys(expected).length) {
    for (const [key, value] of Object.entries(expected)) {
      verify(Reflect.get(actual, key), value, `${path}.${key}`)
    }
    return
  }
  throw new Error(`${path}: получено ${actual}, эталон ${expected}`)
}
