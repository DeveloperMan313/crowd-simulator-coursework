import type { Result } from './batch-worker'

export function summaryRows(results: Result[]) {
  const base = results.find(r => r.scenario.id === 'base')?.data
  const ref = base && 'summary' in base ? base.summary : null
  return results.map(({ scenario, data, wallS }) => {
    if ('summary' in data) {
      const s = data.summary
      return {
        ...scenario, wallS, ...s,
        deltaOnTime: ref ? s.onTime - ref.onTime : null,
        deltaTravelS: ref && ref.meanTravelS !== null && s.meanTravelS !== null
          ? s.meanTravelS - ref.meanTravelS : null,
        deltaDensity: ref ? s.averageDensity - ref.averageDensity : null,
      }
    }
    const { count, crossed, durationS, specificFlow } = data
    return { ...scenario, wallS, count, crossed, durationS, specificFlow }
  })
}

export function csv(rows: Record<string, unknown>[]) {
  const keys = [...new Set(rows.flatMap(row => Object.keys(row)))]
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`
  return [keys.map(cell).join(','), ...rows.map(row => keys.map(k => cell(row[k])).join(','))].join('\r\n')
}
