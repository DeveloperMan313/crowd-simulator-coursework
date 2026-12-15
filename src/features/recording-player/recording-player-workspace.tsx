import { useRef, type ChangeEvent, type ReactNode } from 'react'
import { isSimulationSpeed, SIMULATION_SPEEDS } from '@/engine/core'
import type { RecordingSnapshot } from '@/engine/recording'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import {
  formatOccupancy,
  formatPointLabel,
  occupancyRatio,
} from '@/features/simulation-canvas'
import { cn } from '@/lib/utils'
import { RecordingPlayerCanvas } from './recording-player-canvas'
import { experiments } from './experiments'
import {
  formatElapsedSeconds,
  formatModelDateTime,
  formatModelDuration,
  formatNumber,
  formatSnapshotKind,
} from './recording-presentation'
import {
  useRecordingPlayer,
  type RecordingPlayerController,
  type RecordingPlayerStatus,
} from './use-recording-player'

const selectClass =
  'h-7 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'

const STATUS_LABELS: Readonly<
  Record<
    RecordingPlayerStatus,
    { readonly label: string; readonly variant: 'outline' | 'secondary' | 'destructive' }
  >
> = {
  empty: { label: 'Файл не открыт', variant: 'outline' },
  loading: { label: 'Чтение…', variant: 'secondary' },
  ready: { label: 'Только просмотр', variant: 'secondary' },
  error: { label: 'Ошибка', variant: 'destructive' },
}

function PanelSection({
  title,
  children,
  testId,
}: {
  title: string
  children: ReactNode
  testId: string
}) {
  return (
    <section
      data-testid={testId}
      className="space-y-2 border-t pt-3 first:border-t-0 first:pt-0"
    >
      <h2 className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h2>
      {children}
    </section>
  )
}

function MetadataRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="contents">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

function MetadataPanel({ controller }: { controller: RecordingPlayerController }) {
  const recording = controller.recording
  if (!recording) return null
  const { launch, metadata } = recording
  const settings = launch.appliedSettings
  return (
    <PanelSection title="Метаданные" testId="recording-metadata">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
        <MetadataRow label="Карта">
          <span data-testid="recording-map-name" className="font-medium">
            {launch.map.name}
          </span>
          <span className="font-mono text-muted-foreground"> · {launch.map.id}</span>
        </MetadataRow>
        <MetadataRow label="Расписание">
          <span data-testid="recording-schedule-name" className="font-medium">
            {launch.schedule.name}
          </span>
          <span className="font-mono text-muted-foreground">
            {' '}
            · {launch.schedule.id}
          </span>
        </MetadataRow>
        <MetadataRow label="Период">
          <span data-testid="recording-period" className="font-mono">
            {launch.period.start} — {launch.period.end}
          </span>
        </MetadataRow>
        <MetadataRow label="Интервал">
          <span data-testid="recording-interval" className="font-mono">
            {formatNumber(recording.intervalSeconds, 2)} с модели
          </span>
        </MetadataRow>
        <MetadataRow label="Seed">
          <span data-testid="recording-seed" className="font-mono">
            {metadata.seed}
          </span>
          <span className="text-muted-foreground">
            {' '}
            · {launch.renderEnabled ? 'с рендером' : 'без рендера'}
          </span>
        </MetadataRow>
        <MetadataRow label="Снимки">
          <span data-testid="recording-snapshots" className="font-mono">
            {recording.snapshotCount} · блоков {recording.blockCount}
          </span>
          <span className="text-muted-foreground">
            {' '}
            · {recording.finalized ? 'завершена' : 'промежуточная'}
          </span>
        </MetadataRow>
        <MetadataRow label="Агенты">
          <span className="font-mono">
            {recording.agents.length} · групп {launch.groups.length}
          </span>
        </MetadataRow>
        <MetadataRow label="Версия">
          <span className="font-mono">
            .crowdrec v{recording.formatVersion}
          </span>
        </MetadataRow>
      </dl>
      <details className="text-[11px] text-muted-foreground" data-testid="recording-settings-details">
        <summary className="cursor-pointer font-medium text-foreground">
          Фактические параметры модели
        </summary>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 font-mono">
          <MetadataRow label="Шаг">
            {formatNumber(settings.stepFrequencyHz, 2)} Гц ·{' '}
            {formatNumber(settings.stepSeconds, 4)} с
          </MetadataRow>
          <MetadataRow label="Ячейка">
            {formatNumber(settings.cellSizeM, 2)} м
          </MetadataRow>
          <MetadataRow label="Соседи">
            {formatNumber(settings.neighborRadiusM, 2)} м ·{' '}
            {formatNumber(settings.neighborAngleDeg, 1)}°
          </MetadataRow>
          <MetadataRow label="Веса">
            следование {formatNumber(settings.followWeight, 2)} · разделение{' '}
            {formatNumber(settings.separationWeight, 2)}
          </MetadataRow>
          <MetadataRow label="Пересечения">
            допуск {formatNumber(settings.overlapToleranceM, 3)} м ·{' '}
            {settings.collisionIterations} итераций
          </MetadataRow>
          <MetadataRow label="Запас пути">
            {formatNumber(settings.pathTimeMargin, 2)}
          </MetadataRow>
          <MetadataRow label="Помещения">
            вместимость {settings.roomCapacity} · пропускная{' '}
            {formatNumber(settings.roomThroughput, 2)} чел/с
          </MetadataRow>
        </dl>
      </details>
    </PanelSection>
  )
}

function PlaybackControls({
  controller,
}: {
  controller: RecordingPlayerController
}) {
  const {
    recording,
    snapshot,
    modelTimeMs,
    elapsedMs,
    durationMs,
    playing,
    speed,
  } = controller
  if (!recording || !snapshot) return null
  const rangeMax = Math.max(1, durationMs)
  const rangeValue =
    durationMs > 0
      ? Math.min(durationMs, Math.max(0, Math.round(elapsedMs)))
      : 0
  const progressPercent =
    durationMs > 0 ? Math.min(100, Math.max(0, (elapsedMs / durationMs) * 100)) : 0
  const onSeekInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const value = Number(event.target.value)
    if (Number.isFinite(value)) {
      controller.seek(recording.firstModelTimeMs + value)
    }
  }
  const onSpeedChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const value = Number(event.target.value)
    if (isSimulationSpeed(value)) controller.setSpeed(value)
  }
  return (
    <PanelSection title="Воспроизведение" testId="recording-controls">
      <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          <span
            data-testid="recording-time"
            data-model-time-ms={String(modelTimeMs)}
            data-elapsed-seconds={String(elapsedMs / 1000)}
            className="font-mono font-medium text-foreground"
          >
            {formatModelDateTime(modelTimeMs)}
          </span>
          <span className="font-mono text-muted-foreground">
            +{formatElapsedSeconds(elapsedMs)} с
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          <div
            className="h-full bg-primary"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
        <input
          type="range"
          data-testid="recording-timeline"
          aria-label="Позиция воспроизведения"
          min={0}
          max={rangeMax}
          step={1}
          value={rangeValue}
          onChange={onSeekInput}
          disabled={durationMs <= 0}
          className="w-full accent-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50"
        />
        <div className="flex justify-between font-mono text-[10px] text-muted-foreground">
          <span>0:00.00</span>
          <span>{formatModelDuration(durationMs)}</span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="recording-prev"
          aria-label="Предыдущий снимок"
          onClick={() => controller.stepSnapshot(-1)}
          disabled={snapshot.index <= 0}
        >
          Назад
        </Button>
        <Button
          type="button"
          size="xs"
          data-testid="recording-play-toggle"
          aria-label={playing ? 'Пауза' : 'Воспроизвести'}
          onClick={controller.togglePlay}
        >
          {playing ? 'Пауза' : 'Пуск'}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="recording-next"
          aria-label="Следующий снимок"
          onClick={() => controller.stepSnapshot(1)}
          disabled={snapshot.index >= recording.snapshotCount - 1}
        >
          Вперёд
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="recording-back"
          aria-label="Назад на 1 секунду"
          onClick={() => controller.seek(modelTimeMs - 1000)}
        >
          −1 с
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="recording-forward"
          aria-label="Вперёд на 1 секунду"
          onClick={() => controller.seek(modelTimeMs + 1000)}
        >
          +1 с
        </Button>
      </div>

      <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>Скорость</span>
        <select
          data-testid="recording-speed"
          aria-label="Скорость воспроизведения"
          className={cn(selectClass, 'w-24 font-mono')}
          value={speed}
          onChange={onSpeedChange}
        >
          {SIMULATION_SPEEDS.map((item) => (
            <option key={item} value={item}>
              {item}×
            </option>
          ))}
        </select>
      </label>

      <p
        data-testid="recording-snapshot-info"
        data-snapshot-index={snapshot.index}
        data-snapshot-kind={snapshot.kind}
        className="text-[10px] text-muted-foreground tabular-nums"
      >
        Снимок {snapshot.index + 1} из {recording.snapshotCount} ·{' '}
        {formatSnapshotKind(snapshot.kind)} · шаг {snapshot.step} ·{' '}
        {formatModelDateTime(snapshot.modelTimeMs)}
      </p>
    </PanelSection>
  )
}

function AgentPanel({ controller }: { controller: RecordingPlayerController }) {
  const { recording, selectedAgent, selectedAgentId } = controller
  if (!recording) return null
  const map = recording.launch.map
  const onAgentSelect = (event: ChangeEvent<HTMLSelectElement>): void => {
    controller.selectAgent(event.target.value === '' ? null : event.target.value)
  }
  return (
    <PanelSection title="Выбранный агент" testId="recording-agent">
      <label className="grid gap-1 text-[11px] text-muted-foreground">
        <span>Агент</span>
        <select
          data-testid="recording-agent-select"
          aria-label="Выбранный агент"
          className={selectClass}
          value={selectedAgentId ?? ''}
          onChange={onAgentSelect}
        >
          <option value="">Не выбран</option>
          {recording.agents.map((agent) => (
            <option key={agent.agentId} value={agent.agentId}>
              {agent.fullName || 'Без имени'} · {agent.agentId}
            </option>
          ))}
        </select>
      </label>
      {selectedAgent ? (
        <div
          data-testid="recording-agent-info"
          data-agent-id={selectedAgent.agentId}
          data-agent-group={selectedAgent.groupId}
          data-speed={formatNumber(selectedAgent.speedMps, 4)}
          className="space-y-1.5 rounded-md border bg-background/70 px-2.5 py-2"
        >
          <div className="min-w-0">
            <div className="truncate font-semibold">
              {selectedAgent.fullName || 'Без имени'}
            </div>
            <div className="truncate font-mono text-[10px] text-muted-foreground">
              ID: {selectedAgent.agentId} · группа: {selectedAgent.groupId}
            </div>
          </div>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 tabular-nums">
            <MetadataRow label="Факт. скорость">
              <span data-testid="recording-agent-speed">
                {formatNumber(selectedAgent.speedMps)} м/с (
                {formatNumber(selectedAgent.velocity.x)};{' '}
                {formatNumber(selectedAgent.velocity.y)})
              </span>
            </MetadataRow>
            <MetadataRow label="Цель">
              <span data-testid="recording-agent-goal">
                {formatPointLabel(map, selectedAgent.goalPointId)}
              </span>
            </MetadataRow>
            <MetadataRow label="Помещение">
              <span data-testid="recording-agent-inside">
                {selectedAgent.insidePointId
                  ? formatPointLabel(map, selectedAgent.insidePointId)
                  : '—'}
              </span>
            </MetadataRow>
            <MetadataRow label="Позиция">
              {formatNumber(selectedAgent.position.x)};{' '}
              {formatNumber(selectedAgent.position.y)} м
            </MetadataRow>
            <MetadataRow label="Состояние">
              {selectedAgent.phase === 'inside' ? 'в помещении' : 'на карте'}
            </MetadataRow>
            <MetadataRow label="Радиус">
              {formatNumber(selectedAgent.radiusM, 3)} м
            </MetadataRow>
            <MetadataRow label="Макс. скорость">
              {formatNumber(selectedAgent.maxSpeedMps)} м/с
            </MetadataRow>
            <MetadataRow label="Ускорение">
              {formatNumber(selectedAgent.accelerationMps2)} м/с²
            </MetadataRow>
          </dl>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          ЛКМ по агенту на карте или выберите его из списка.
        </p>
      )}
    </PanelSection>
  )
}

function RoomsPanel({ snapshot }: { snapshot: RecordingSnapshot | null }) {
  if (!snapshot) return null
  return (
    <PanelSection title="Заполненность помещений" testId="recording-rooms">
      {snapshot.points.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">
          На карте нет помещений.
        </p>
      ) : (
        <ul className="space-y-2">
          {snapshot.points.map((point) => {
            const ratio = occupancyRatio(point.occupancy, point.capacity)
            return (
              <li
                key={point.pointId}
                data-testid={`recording-room-${point.pointId}`}
                data-occupancy={point.occupancy}
                data-capacity={point.capacity}
                data-free={point.freeCapacity}
                className="space-y-1"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 truncate text-[11px] font-medium">
                    {point.name}{' '}
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {point.pointId}
                    </span>
                  </span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {formatOccupancy(point)}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label={`Занятость ${point.name}`}
                  aria-valuemin={0}
                  aria-valuemax={point.capacity}
                  aria-valuenow={point.occupancy}
                  className="h-1.5 overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full bg-[var(--canvas-point)]"
                    style={{ width: `${ratio * 100}%` }}
                  />
                </div>
                <div className="text-[10px] text-muted-foreground tabular-nums">
                  Свободно: {point.freeCapacity} · очередь входа:{' '}
                  {point.entryQueueLength} · выхода: {point.exitQueueLength} ·
                  пропускная: {formatNumber(point.throughput)} чел/с
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </PanelSection>
  )
}

export function RecordingPlayerWorkspace() {
  const controller = useRecordingPlayer()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { status, fileName, recording, snapshot, playing, speed, modelTimeMs, elapsedMs, error } =
    controller
  const ready = status === 'ready' && recording !== null && snapshot !== null
  const statusBadge = STATUS_LABELS[status]

  const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void controller.openFile(file)
  }

  return (
    <div className="flex h-[calc(100dvh-3.5625rem)] min-h-[32rem] w-full">
      <aside
        aria-label="Плеер записей"
        className="flex max-h-[55vh] w-full shrink-0 flex-col gap-3 overflow-y-auto border-b bg-card p-3 text-xs md:h-full md:max-h-none md:w-[24rem] md:min-w-[24rem] md:border-r md:border-b-0"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-lg leading-tight font-semibold tracking-tight">
              Записи
            </h1>
            <p
              data-testid="recording-file-name"
              className="truncate text-[11px] text-muted-foreground"
            >
              {fileName ?? 'Локальный файл .crowdrec'}
            </p>
          </div>
          <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="recording-open-button"
            onClick={() => fileInputRef.current?.click()}
          >
            Открыть .crowdrec
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".crowdrec,application/gzip,application/octet-stream"
            aria-label="Файл записи .crowdrec"
            data-testid="recording-file-input"
            className="sr-only"
            onChange={onFileChange}
          />
          {status === 'loading' && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="recording-cancel"
              onClick={controller.close}
            >
              Отменить загрузку
            </Button>
          )}
          {ready && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="recording-close"
              onClick={controller.close}
            >
              Закрыть
            </Button>
          )}
        </div>

        <label className="grid gap-1 text-[11px] text-muted-foreground">
          <span>Эксперименты РПЗ</span>
          <select
            aria-label="Эксперименты РПЗ"
            className={selectClass}
            value={controller.experimentId ?? ''}
            onChange={(event) => {
              const experiment = experiments.find(item => item.id === event.target.value)
              if (experiment) void controller.openExperiment(experiment)
            }}
          >
            <option value="" disabled>Выберите запись</option>
            {experiments.map(({ id, title }) => (
              <option key={id} value={id}>{title}</option>
            ))}
          </select>
        </label>

        {status === 'loading' && (
          <div
            role="status"
            data-testid="recording-loading"
            className="rounded-md border bg-background/60 px-2.5 py-2 text-[11px] text-muted-foreground"
          >
            Чтение и проверка записи… Файл не должен терять отзывчивость
            интерфейса.
          </div>
        )}

        {error && (
          <div
            role="alert"
            data-testid="recording-error"
            className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-[11px] text-destructive"
          >
            <div className="font-medium">Не удалось открыть запись</div>
            <div>{error}</div>
          </div>
        )}

        {ready ? (
          <>
            <MetadataPanel controller={controller} />
            <Separator />
            <PlaybackControls controller={controller} />
            <Separator />
            <AgentPanel controller={controller} />
            <Separator />
            <RoomsPanel snapshot={snapshot} />
          </>
        ) : (
          status !== 'loading' && (
            <p className="text-[11px] text-muted-foreground">
              Запись самодостаточна: карта, агенты, расписание и снимки читаются
              из файла без обращения к локальной базе. Продолжение расчёта из
              записи не предусмотрено.
            </p>
          )
        )}
      </aside>

      <main className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-[var(--canvas-background)]">
        {ready && recording && snapshot ? (
          <>
            <RecordingPlayerCanvas
              recording={recording}
              snapshot={snapshot}
              selectedAgent={controller.selectedAgent}
              onSelectAgent={controller.selectAgent}
            />
            <div
              data-testid="recording-hud"
              className="pointer-events-none absolute top-2 right-2 z-10 space-y-0.5 rounded-md border bg-card/90 px-2 py-1 text-[11px] text-muted-foreground shadow-sm backdrop-blur-sm"
            >
              <p className="font-mono font-medium text-foreground">
                {formatModelDateTime(modelTimeMs)} · +{formatElapsedSeconds(elapsedMs)} с
              </p>
              <p className="font-mono">
                {playing ? 'воспроизведение' : 'пауза'} · {speed}× · снимок{' '}
                {snapshot.index + 1}/{recording.snapshotCount}
              </p>
            </div>
          </>
        ) : (
          <div
            data-testid="recording-canvas-placeholder"
            className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground"
          >
            {status === 'loading'
              ? 'Чтение записи .crowdrec…'
              : status === 'error'
                ? 'Запись не открыта из-за ошибки. Выберите исправный файл.'
                : 'Откройте локальный файл .crowdrec, чтобы просмотреть карту, агентов и заполненность помещений.'}
          </div>
        )}
      </main>
    </div>
  )
}
