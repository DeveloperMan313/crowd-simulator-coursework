import { runBottleneck } from './bottleneck'
import { runCampus } from './campus'
import type { Scenario } from './batch-plan'

function compute(scenario: Scenario) {
  const start = performance.now()
  const data = scenario.kind === 'campus'
    ? runCampus(scenario, progress => postMessage({ progress }))
    : runBottleneck(scenario.width)
  return { scenario, data, wallS: (performance.now() - start) / 1000 }
}

export type Result = ReturnType<typeof compute>

self.onmessage = ({ data }: MessageEvent<Scenario>) => {
  try {
    postMessage({ result: compute(data) })
  } catch (error) {
    postMessage({ error: String(error) })
  }
}
