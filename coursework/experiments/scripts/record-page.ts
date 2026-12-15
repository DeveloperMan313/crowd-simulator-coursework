import { order, plan, type Job, type Update } from './record-plan'

const start = document.querySelector<HTMLButtonElement>('#start')!
const workers = document.querySelector<HTMLInputElement>('#workers')!
const status = document.querySelector('#status')!
const rows = document.querySelector<HTMLTableSectionElement>('#rows')!
const files = new Map<string, Blob>()
const cells = new Map(order.map(s => {
  const row = rows.insertRow()
  row.insertCell().textContent = `${s.id} · ${s.title}`
  const progress = row.insertCell()
  progress.textContent = 'В очереди'
  return [s.id, { progress, links: row.insertCell() }]
}))

function downloads(cell: HTMLTableCellElement, id: string, blob: Blob) {
  function link(data: Blob, name: string) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(data)
    a.download = a.textContent = name
    cell.append(a)
  }
  const name = `${id}.crowdrec`
  link(blob, name)
  const mib = 1024 ** 2
  if (blob.size >= 4.9 * mib) {
    const size = 4 * mib
    for (let i = 0; i * size < blob.size; i++) {
      link(blob.slice(i * size, (i + 1) * size), `${name}.part${i + 1}`)
    }
  }
}

function record(job: Job) {
  const { id } = job.scenario
  const { progress, links } = cells.get(id)!
  progress.textContent = 'Запуск…'
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL('./record-worker.ts', import.meta.url), { type: 'module' })
    worker.onerror = event => {
      worker.terminate()
      reject(new Error(event.message || 'Ошибка загрузки воркера'))
    }
    worker.onmessage = ({ data }: MessageEvent<Update>) => {
      if ('progress' in data) {
        progress.textContent = data.progress
        return
      }
      worker.terminate()
      if ('error' in data) return reject(new Error(data.error))
      files.set(id, data.blob)
      downloads(links, id, data.blob)
      progress.textContent = `Проверено · ${job.expected.steps} шагов · ${data.frames} кадров · ${(data.blob.size / 1024 ** 2).toFixed(2)} МиБ`
      resolve()
    }
    worker.postMessage(job)
  })
}

async function load() {
  const response = await fetch('./results/series.json.gz')
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  // Vite может уже распаковать архив через Content-Encoding.
  const bytes = new Uint8Array(await response.arrayBuffer())
  const body = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')))
    : new Response(bytes)
  const jobs = plan(await body.json())
  status.textContent = 'Эталон загружен'
  start.disabled = false
  start.onclick = async () => {
    if (!workers.reportValidity()) return
    start.disabled = workers.disabled = true
    const queue = jobs.filter(j => !files.has(j.scenario.id))
    const count = () => { status.textContent = `Проверено ${files.size} из ${jobs.length}` }
    count()
    async function consume() {
      while (queue.length) {
        const job = queue.shift()!
        try {
          await record(job)
        } catch (error) {
          cells.get(job.scenario.id)!.progress.textContent = String(error)
        }
        count()
      }
    }
    await Promise.all(Array.from({ length: workers.valueAsNumber }, consume))
    if (files.size < jobs.length) {
      start.textContent = 'Повторить неудачные'
      start.disabled = workers.disabled = false
    }
  }
}

load().catch(error => { status.textContent = String(error) })
