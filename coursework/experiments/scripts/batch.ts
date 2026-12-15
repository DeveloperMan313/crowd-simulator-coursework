import { cases, type Scenario } from './batch-plan'
import { csv, summaryRows } from './batch-export'
import type { Result } from './batch-worker'
import Dexie from 'dexie'

const el = (id: string) => document.getElementById(id)!
const starts = ['base', 'rest', 'start'].map(id => el(id) as HTMLButtonElement)
const scope = el('scope') as HTMLSelectElement
const stop = el('stop') as HTMLButtonElement
const bar = el('progress') as HTMLProgressElement
const inputs = cases.map(scenario => {
  const label = document.createElement('label')
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = scenario.id === 'base'
  label.append(input, scenario.title)
  el('cases').append(label)
  return input
})
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-set]')) {
  button.onclick = () => inputs.forEach((input, i) => {
    input.checked = button.dataset.set === 'all' || button.dataset.set === cases[i]!.kind
  })
}

let worker: Worker | null = null
let timer: number
const results = new Map<string, Result>()
const db = new Dexie('rpz-experiments-v1')
db.version(1).stores({ runs: 'scenario.id' })
const runs = db.table<Result, string>('runs')
const rows = () => summaryRows([...results.values()])
const json = (id = '') => JSON.stringify([...results.values()].filter(r => !id || r.scenario.id === id))

function remember(result: Result) {
  const { id, title } = result.scenario
  if (!results.has(id)) scope.add(new Option(title, id))
  results.set(id, result)
}

function saved() {
  el('storage').textContent = `В этом браузере сохранено: ${results.size} из ${cases.length}. Повторный запуск заменит результат после завершения.`
}

function delta(value: number | null) {
  return value === null ? '—' : `${value > 0 ? '+' : ''}${Number(value.toFixed(2))}`
}

function render() {
  for (const kind of ['campus', 'bottleneck']) el(kind).replaceChildren()
  for (const r of rows()) {
    const tr = document.createElement('tr')
    const cells = 'onTime' in r
      ? [r.title, r.entered524By10, r.earlyExits524, r.onTime, delta(r.deltaOnTime),
        r.arrived, r.late, r.missing, r.counterArrived, `${r.west} / ${r.east}`, r.maxEntry515, r.meanTravelS,
        delta(r.deltaTravelS), r.averageDensity, r.averageSpeedMps]
      : [r.title, `${r.crossed}/${r.count}`, r.durationS, r.specificFlow]
    for (const cell of cells) {
      tr.insertCell().textContent = typeof cell === 'number' ? String(Number(cell.toFixed(3))) : cell ?? '—'
    }
    el(r.kind).append(tr)
  }
}

function finish(text: string) {
  worker?.terminate()
  worker = null
  clearInterval(timer)
  el('current').textContent = text
  starts.forEach(button => button.disabled = false)
  stop.disabled = true
}

function run(ids: string[]) {
  if (worker) throw new Error('Серия уже выполняется')
  const queue = cases.filter(c => ids.includes(c.id))
  if (!queue.length || queue.length !== new Set(ids).size) throw new Error('Проверьте выбор сценариев')
  worker = new Worker(new URL('./batch-worker.ts', import.meta.url), { type: 'module' })
  starts.forEach(button => button.disabled = true)
  stop.disabled = false
  bar.max = queue.length
  bar.value = 0
  const begin = performance.now()
  const clock = () => { el('clock').textContent = `Прошло ${((performance.now() - begin) / 1000).toFixed(1)} с ·` }
  timer = window.setInterval(clock, 250)
  function next() {
    clock()
    const c = queue[bar.value]
    if (!c) return finish(`Завершено: ${bar.value} из ${bar.max}`)
    el('current').textContent = `${bar.value + 1} из ${bar.max} · ${c.title}`
    el('params').textContent = describe(c)
    el('detail').textContent = 'Расчёт…'
    worker!.postMessage(c)
  }
  worker.onerror = event => finish(`Ошибка: ${event.message}`)
  const currentWorker = worker
  worker.onmessage = async ({ data }) => {
    if (data.error) return finish(`Ошибка: ${data.error}`)
    if (data.progress) {
      el('detail').textContent = data.progress
      return
    }
    const result: Result = data.result
    remember(result)
    render()
    try {
      await runs.put(result)
      saved()
    } catch (e) {
      el('storage').textContent = `Не удалось сохранить в браузере: ${e}. Скачайте до перезагрузки!`
    }
    if (worker !== currentWorker) return
    bar.value++
    el('detail').textContent = `Последний расчёт: ${result.wallS.toFixed(2)} с`
    next()
  }
  next()
}

function describe(c: Scenario) {
  if (c.kind === 'bottleneck') return `60 агентов · ширина ${c.width} м · 120 с`
  return `${c.count + c.counter} агентов (${c.count} + ${c.counter}) · сдвиг ${c.staggerMinutes} мин · двери 2 / ${c.throughput} чел/с · согласование ${c.followWeight} · разделение ${c.separationWeight}`
}

el('base').onclick = () => run(['base'])
el('rest').onclick = () => run(cases.slice(1).map(c => c.id))
el('start').onclick = () => {
  el('message').textContent = ''
  try { run(cases.filter((_, i) => inputs[i]!.checked).map(c => c.id)) }
  catch (e) { el('message').textContent = String(e) }
}
stop.onclick = () => finish(`Остановлено · завершено ${bar.value} из ${bar.max}`)
el('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(json(scope.value))
    el('message').textContent = 'Скопировано'
  } catch { el('message').textContent = 'Буфер недоступен. Скачайте JSON.' }
}
for (const format of ['json', 'csv']) {
  el(format).onclick = () => {
    const content = format === 'json' ? json(scope.value) : csv(rows().filter(r => !scope.value || scope.value === r.id))
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([content], {
      type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8',
    }))
    link.download = `${scope.value || 'experiments'}.${format}`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  }
}

starts.forEach(button => button.disabled = true)
try {
  for (const result of await runs.toArray()) remember(result)
  saved()
  render()
} catch (e) {
  el('storage').textContent = `Ошибка чтения IndexedDB: ${e}`
}
starts.forEach(button => button.disabled = false)
Object.assign(window, { batch: {
  cases, run, rows, json, stop: () => stop.click(),
  get running() { return worker !== null },
  get results() { return [...results.values()] },
} })
