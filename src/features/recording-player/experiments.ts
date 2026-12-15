import type { CrowdrecRecording } from '@/engine/recording'

// Только подписи и точки просмотра из плана РПЗ, без зависимостей от расчёта.
function campus(id: string, title: string, secondsAfterTen = 390) {
  return { id, title, secondsAfterTen }
}

export const experiments = [
  campus('base', 'База'),
  ...[87, 290].map(n => campus(`n${n}`, `Поток ${n}`)),
  ...[0, 100, 150].map(n => campus(`c${n}`, `Встречные ${n}`)),
  ...[1, 3, 5].map(n => campus(`s${n}`, `Сдвиг +${n} мин`)),
  ...[1, 3].map(n => campus(`d${n}`, `515ю: ${n} чел/с`)),
  campus('angle0', 'Без согласования (10⁻¹⁴°)'),
  campus('sep05', 'Разделение ×0,5'),
  campus('k2', 'Запас пути k = 2,0', 250),
  campus('k3', 'Запас пути k = 3,0', 80),
  ...[8, 9, 10, 11, 12].map(n => ({
    id: `w${n}`,
    title: `Проём ${(n / 10).toFixed(1)} м`,
    secondsAfterTen: null,
  })),
]

export type Experiment = (typeof experiments)[number]

export async function fetchExperiment(name: string, signal: AbortSignal) {
  const path = `/coursework/experiments/recordings/${name}`
  const url = import.meta.env.DEV ? path : (await import('./experiment-urls')).urls[path]
  const unavailable = `Запись ${name} пока недоступна`
  if (!url) throw new Error(unavailable)
  const response = await fetch(url, { signal })
  // При отсутствии файла Vite может вернуть HTML приложения со статусом 200.
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error(unavailable)
  }
  return response.arrayBuffer()
}

export function experimentStart(recording: CrowdrecRecording, experiment: Experiment) {
  const { firstModelTimeMs, lastModelTimeMs } = recording
  if (experiment.secondsAfterTen === null) return firstModelTimeMs
  // Модельное время не зависит от часового пояса браузера.
  const time = new Date(firstModelTimeMs)
  const target = time.setUTCHours(10, 0, experiment.secondsAfterTen, 0)
  return target >= firstModelTimeMs && target < lastModelTimeMs ? target : firstModelTimeMs
}
