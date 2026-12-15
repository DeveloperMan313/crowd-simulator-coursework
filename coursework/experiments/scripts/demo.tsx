import { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@/styles/globals.css'
import type { SimulationLaunchInput } from '@/engine/core'
import { flattenScheduleAgentMembers } from '@/features/simulation/simulation-agents'
import { useSimulationController } from '@/features/simulation/use-simulation-controller'
import { SimulationCanvas } from '@/features/simulation-canvas'
import { tryParseLocalDateTime } from '@/models/time'
import { getDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'
import { makeBottleneck } from './bottleneck'
import { goal } from './bottleneck-map'
import { importDemo, parseDemo } from './demo-data'
import mapJson from '../maps/guk.json?raw'
import scheduleJson from '../schedules/guk.json?raw'

const groupFiles = import.meta.glob<string>('../groups/*.json', {
  eager: true, query: '?raw', import: 'default',
})

const labels = {
  idle: 'Запуск', preparing: 'Подготовка', running: 'Расчёт', paused: 'Пауза',
  completed: 'Завершено', cancelled: 'Отменено', failed: 'Ошибка',
}

type Scene = { input: SimulationLaunchInput; campus: boolean; keyId: number }

function Player({ input, campus }: Scene) {
  const { controller, state, creationError } = useSimulationController()
  const [error, setError] = useState('')
  const [autoPause, setAutoPause] = useState(false)
  const agents = useMemo(() => flattenScheduleAgentMembers(input), [input])

  useEffect(() => {
    if (!controller) return
    const unsubscribe = controller.subscribe(event => {
      if (event.type === 'prepared') void controller.setSpeed(campus ? 30 : 2)
      if (event.type === 'commandResult' && !event.result.ok) {
        setError(event.result.message ?? 'Команда отклонена')
      }
    })
    void controller.launch(input).then(result => {
      if (!result.ok) {
        const { issues, diagnostics } = result.validation
        setError([...issues, ...diagnostics].map(d => d.message).join('; ') || 'Запуск отклонён')
      }
    })
    return unsubscribe
  }, [controller, input, campus])

  const pauseAt = tryParseLocalDateTime(`${input.schedule.experiment.start.slice(0, 10)}T10:08`)
  const modelTime = state?.lastSnapshot?.modelTimeMs
  useEffect(() => {
    if (autoPause && pauseAt !== null && modelTime !== undefined && modelTime >= pauseAt + 30_000) {
      setAutoPause(false)
      if (state?.status === 'running') void controller?.pause()
    }
  }, [autoPause, pauseAt, modelTime, state?.status, controller])

  if (creationError) return <p role="alert">{creationError}</p>
  if (!controller || !state) return <p>Создание рабочего потока…</p>
  const { status, lastSnapshot: frame, progress } = state
  const active = status === 'running' || status === 'paused'
  const occupancy = (id: string) => frame?.points.find(p => p.pointId === id)?.occupancy ?? '—'
  return <section>
    <header>
      <strong>{campus ? 'ГУК' : 'Сужение 1 м'} · {labels[status]}</strong>
      {status === 'preparing' && progress && `${Math.round(progress.fraction * 100)} %`}
      <span>Время: {frame ? new Date(frame.modelTimeMs).toISOString().slice(11, 19) : '—'}</span>
      <span>{campus
        ? `524: ${occupancy('room-524')} · 515ю: ${occupancy('room-515y')}`
        : `На финише: ${occupancy(goal.id)} из ${agents.length}`}</span>
      <button disabled={!active} onClick={() => void (status === 'paused' ? controller.resume() : controller.pause())}>
        {status === 'paused' ? 'Продолжить' : 'Пауза'}
      </button>
      {(campus ? [30, 60] : [1, 2]).map(speed =>
        <button key={speed} disabled={!active || speed === state.speed}
          onClick={() => void controller.setSpeed(speed)}>{speed}×</button>)}
      {campus && pauseAt !== null && (modelTime === undefined || modelTime < pauseAt + 30_000) &&
        <label><input type="checkbox" checked={autoPause} onChange={e => setAutoPause(e.target.checked)} /> Автопауза в 10:08:30</label>}
      {document.fullscreenEnabled && <button onClick={e => {
        const panel = e.currentTarget.closest('section')!
        void (document.fullscreenElement ? document.exitFullscreen() : panel.requestFullscreen())
          .catch(() => setError('Браузер запретил полноэкранный режим'))
      }}>Полный экран / выход</button>}
    </header>
    {(state.error || error) && <p role="alert">{state.error?.message ?? error}</p>}
    <SimulationCanvas className="demo-canvas" map={input.map} schedule={input.schedule}
      snapshot={frame} agents={agents} onSelectAgent={id => void controller.selectAgent(id)} />
    <p>Масштаб — колесо мыши над нужным участком. Перемещение — пробел и перетаскивание.</p>
  </section>
}

function DemoPage() {
  const [scene, setScene] = useState<Scene>()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')

  async function run(action: 'import' | 'campus' | 'narrow') {
    setError('')
    try {
      if (action === 'import') {
        setBusy(true)
        setResult('')
        const data = parseDemo(mapJson, Object.values(groupFiles), scheduleJson)
        const added = await importDemo(new LocalRepository(getDatabase()), data)
        setResult(`${added ? `Добавлено документов: ${added}` : 'Пример уже загружен'}. Групп: ${data.groups.length}. Выберите карту «${data.map.name}», расписание «${data.schedule.name}» и нажмите «Запустить».`)
      } else {
        const campus = action === 'campus'
        const input = campus ? parseDemo(mapJson, Object.values(groupFiles), scheduleJson) : makeBottleneck(1)
        setScene(previous => ({ input, campus, keyId: (previous?.keyId ?? 0) + 1 }))
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <h1>Движение групп · синтетические данные</h1>
    <p>Демонстрации запускаются без сохранения. Повторный запуск начинает расчёт заново.</p>
    <nav>
      <button disabled={busy} onClick={() => run('campus')}>Показать переход ГУК</button>
      <button disabled={busy} onClick={() => run('narrow')}>Показать сужение 1 м</button>
      <button disabled={busy} onClick={() => run('import')}>{busy ? 'Загрузка…' : 'Загрузить пример ГУК'}</button>
      <a href="/simulation">Перейти в симуляцию</a>
    </nav>
    <p>«Загрузить пример ГУК» сохраняет карту, группы и расписание в этом браузере без замены ваших данных.</p>
    <p role="status">{result}</p>
    {error && <p role="alert">{error}</p>}
    {scene && <Player key={scene.keyId} {...scene} />}
  </>
}

createRoot(document.getElementById('demo')!).render(<DemoPage />)
