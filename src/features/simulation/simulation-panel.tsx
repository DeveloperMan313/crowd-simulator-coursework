import { useRef, type ChangeEvent, type ReactNode } from 'react'
import { SIMULATION_SPEEDS } from '@/engine/core'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import {
  formatPercent,
  PREPARATION_PHASE_LABELS,
} from './simulation-presentation'
import {
  formatSpeedLabel,
  MODEL_SETTING_FIELDS,
} from './simulation-settings'
import type { SimulationWorkspaceController } from './use-simulation-workspace'

const inputClass =
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'
const checkboxClass = 'size-3.5 accent-[var(--primary)]'

function PanelSection({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <section className="space-y-2 border-t pt-3 first:border-t-0 first:pt-0">
      <h2 className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Field({
  label,
  children,
  error,
  className,
}: {
  label: string
  children: ReactNode
  error?: string | null
  className?: string
}) {
  return (
    <label
      className={cn(
        'grid min-w-0 gap-1 text-[11px] text-muted-foreground',
        className,
      )}
    >
      <span>{label}</span>
      {children}
      {error && <span className="text-[10px] text-destructive">{error}</span>}
    </label>
  )
}

export function SimulationPanel({
  workspace,
  pausedSnapshotVisible = false,
  onTogglePausedSnapshot,
}: {
  workspace: SimulationWorkspaceController
  pausedSnapshotVisible?: boolean
  onTogglePausedSnapshot?: () => void
}) {
  const mapFileRef = useRef<HTMLInputElement>(null)
  const scheduleFileRef = useRef<HTMLInputElement>(null)

  const {
    activeSession,
    actionPending,
    appliedSettings,
    busy,
    canLaunch,
    controller,
    creationError,
    engineError,
    loading,
    missingGroupIds,
    modelProgressFraction,
    modelStep,
    notice,
    preparationProgress,
    recordingIntervalApplied,
    recordingIntervalDraft,
    renderEnabled,
    schedulesForMap,
    selectedMap,
    selectedMapId,
    selectedSchedule,
    selectedScheduleId,
    settingsDraft,
    snapshot,
    status,
    storedMaps,
    storedGroups,
    storageDiagnostics,
    totalSteps,
    unreachableAgentCount,
    unreachableGoalCount,
    validation,
  } = workspace

  const configLocked = activeSession !== null || busy
  const issues = validation?.issues ?? []
  const diagnostics = validation?.diagnostics ?? []
  const fieldIssue = (field: string): string | null => {
    const issue = issues.find((item) => item.field === field)
    return issue ? issue.message : null
  }
  const recordingIntervalError =
    fieldIssue('recordingIntervalSeconds') ??
    (fieldIssue('settings.recordingIntervalSeconds') ?? null)
  const recordingExportAvailable =
    activeSession !== null && (status === 'paused' || status === 'completed')
  const recordingExportDisabled =
    !recordingExportAvailable ||
    actionPending !== null ||
    busy ||
    !controller
  const analyticsExportDisabled = recordingExportDisabled
  const generalIssues = issues.filter(
    (issue) =>
      !issue.field ||
      (!issue.field.startsWith('settings.') &&
        issue.field !== 'period.start' &&
        issue.field !== 'period.end'),
  )
  const generalDiagnostics = diagnostics.filter(
    (diagnostic) => diagnostic.code !== 'MISSING_GROUP',
  )
  const missingDiagnostics = diagnostics.filter(
    (diagnostic) => diagnostic.code === 'MISSING_GROUP',
  )

  const handleMapFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void workspace.importMapFile(file)
  }

  const handleScheduleFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void workspace.importScheduleFile(file)
  }

  const statusHint =
    validation === null
      ? 'Выберите карту и её расписание'
      : missingGroupIds.length > 0
        ? `Недостающие группы: ${missingGroupIds.join(', ')}`
        : !validation.ready
          ? 'Запуск заблокирован диагностикой'
          : 'Исходные данные проверены'

  return (
    <aside
      aria-label="Инструменты симуляции"
      className="flex max-h-[52vh] w-full shrink-0 flex-col overflow-y-auto border-b bg-card p-3 text-xs md:h-full md:max-h-none md:w-[23rem] md:min-w-[23rem] md:border-r md:border-b-0"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-lg leading-tight font-semibold tracking-tight">
            Симуляция
          </h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {selectedMap
              ? `${selectedMap.name} · ${selectedSchedule ? selectedSchedule.name : 'расписание не выбрано'}`
              : 'Карта не выбрана'}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          {activeSession ? (
            <Badge variant="secondary">Эксперимент зафиксирован</Badge>
          ) : (
            <Badge variant="outline">Настройка запуска</Badge>
          )}
        </div>
      </div>

      {(creationError || engineError) && (
        <div
          role="alert"
          data-testid="simulation-error"
          className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-[11px] text-destructive"
        >
          <div className="font-medium">
            {creationError ? 'Worker недоступен' : `Ошибка расчёта${engineError?.code ? ` (${engineError.code})` : ''}`}
          </div>
          <div>{creationError ?? engineError?.message}</div>
        </div>
      )}

      <fieldset
        disabled={configLocked}
        className="m-0 min-w-0 space-y-3 border-0 p-0"
      >
        <PanelSection title="Импорт JSON">
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="simulation-import-map-button"
              onClick={() => mapFileRef.current?.click()}
              disabled={configLocked || busy}
            >
              Импорт карты JSON
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid="simulation-import-schedule-button"
              onClick={() => scheduleFileRef.current?.click()}
              disabled={configLocked || busy}
            >
              Импорт расписания JSON
            </Button>
            <input
              ref={mapFileRef}
              type="file"
              accept=".json,application/json"
              aria-label="Файл JSON карты"
              className="sr-only"
              onChange={handleMapFile}
            />
            <input
              ref={scheduleFileRef}
              type="file"
              accept=".json,application/json"
              aria-label="Файл JSON расписания"
              className="sr-only"
              onChange={handleScheduleFile}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="col-span-2"
              onClick={() => void workspace.refreshData()}
              disabled={loading || busy || configLocked}
            >
              Обновить данные
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground">
            Отдельные версионированные JSON карты и расписания. При конфликте ID
            требуется подтверждение актуального снимка записи.
          </p>
        </PanelSection>

        <PanelSection title="Карта и расписание">
          <Field label="Сохранённые карты">
            <select
              aria-label="Сохранённые карты"
              className={inputClass}
              value={selectedMapId}
              onChange={(event) => workspace.selectMap(event.target.value)}
              disabled={loading || configLocked}
            >
              <option value="">Выберите карту</option>
              {storedMaps.map((map) => (
                <option key={map.id} value={map.id}>
                  {map.name} · {map.id}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Сохранённые расписания">
            <select
              aria-label="Сохранённые расписания"
              className={inputClass}
              value={selectedScheduleId}
              onChange={(event) => workspace.selectSchedule(event.target.value)}
              disabled={!selectedMapId || loading || configLocked}
            >
              <option value="">
                {!selectedMapId
                  ? 'Сначала выберите карту'
                  : schedulesForMap.length === 0
                    ? 'Нет расписаний для выбранной карты'
                    : 'Выберите расписание'}
              </option>
              {schedulesForMap.map((schedule) => (
                <option key={schedule.id} value={schedule.id}>
                  {schedule.name} · {schedule.id}
                </option>
              ))}
            </select>
          </Field>
          <p className="text-[10px] text-muted-foreground">
            {selectedMap
              ? `Точек на карте: ${selectedMap.points.length}. Список расписаний ограничен выбранной картой.`
              : 'Карты создаются на /maps, расписания — на /schedules. Сначала импортируйте или выберите карту.'}
          </p>
        </PanelSection>

        <PanelSection title="Период запуска">
          <div className="grid gap-1.5">
            <Field
              label="Начало запуска"
              error={fieldIssue('period.start')}
            >
              <input
                aria-label="Начало запуска"
                aria-invalid={Boolean(fieldIssue('period.start'))}
                className={inputClass}
                type="text"
                placeholder="ГГГГ-ММ-ДДTЧЧ:ММ"
                autoComplete="off"
                spellCheck={false}
                value={workspace.periodStart}
                onChange={(event) => workspace.setPeriod('start', event.target.value)}
                disabled={configLocked}
              />
            </Field>
            <Field label="Конец запуска" error={fieldIssue('period.end')}>
              <input
                aria-label="Конец запуска"
                aria-invalid={Boolean(fieldIssue('period.end'))}
                className={inputClass}
                type="text"
                placeholder="ГГГГ-ММ-ДДTЧЧ:ММ"
                autoComplete="off"
                spellCheck={false}
                value={workspace.periodEnd}
                onChange={(event) => workspace.setPeriod('end', event.target.value)}
                disabled={configLocked}
              />
            </Field>
            <div className="flex items-center justify-between gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={workspace.resetPeriodToSchedule}
                disabled={!selectedSchedule || configLocked}
              >
                По расписанию
              </Button>
              <span className="text-[10px] text-muted-foreground">
                Правка периода не меняет расписание
              </span>
            </div>
          </div>
        </PanelSection>

        <PanelSection title="Параметры модели">
          <div className="grid grid-cols-2 gap-1.5">
            {MODEL_SETTING_FIELDS.map((field) => {
              const error = fieldIssue(`settings.${field.key}`)
              return (
                <Field
                  key={field.key}
                  label={field.label}
                  error={error}
                  className={
                    field.key === 'pathTimeMargin' ? 'col-span-2' : undefined
                  }
                >
                  <input
                    aria-label={field.label}
                    aria-invalid={Boolean(error)}
                    className={inputClass}
                    type="number"
                    step={field.step}
                    min={field.min}
                    max={field.max}
                    value={settingsDraft[field.key]}
                    onChange={(event) =>
                      workspace.updateSetting(field.key, event.target.value)
                    }
                    disabled={configLocked}
                  />
                  {field.hint && (
                    <span className="text-[10px] text-muted-foreground">
                      {field.hint}
                    </span>
                  )}
                </Field>
              )
            })}
          </div>
          <label className="flex items-start gap-2 rounded-md border border-dashed p-2 text-[11px] text-foreground">
            <input
              type="checkbox"
              className={checkboxClass}
              aria-label="Максимально быстрый расчёт без отрисовки"
              checked={!renderEnabled}
              onChange={(event) =>
                workspace.setRenderEnabled(!event.target.checked)
              }
              disabled={configLocked}
            />
            <span>
              Максимально быстрый расчёт без отрисовки
              <span className="block text-[10px] text-muted-foreground">
                Явный headless-режим без ограничения скорости: периодические
                кадры не запрашиваются, толпа не отрисовывается во время
                расчёта. Пауза, результаты и снимок на паузе остаются доступны.
              </span>
            </span>
          </label>
          <p className="text-[10px] text-muted-foreground">
            Вместимость и пропускная способность помещений берутся из конкретных
            точек карты; глобальные значения по умолчанию 500 чел. и 2 чел/с
            используются только при создании точки.
          </p>
        </PanelSection>

        <PanelSection title="Запись эксперимента">
          <Field
            label="Интервал снимков записи, с"
            error={recordingIntervalError}
          >
            <input
              aria-label="Интервал снимков записи, с"
              aria-invalid={Boolean(recordingIntervalError)}
              className={inputClass}
              type="number"
              min="0"
              step="any"
              value={recordingIntervalDraft}
              onChange={(event) =>
                workspace.updateRecordingInterval(event.target.value)
              }
              disabled={configLocked}
            />
          </Field>
          <p className="text-[10px] text-muted-foreground">
            Постоянная запись .crowdrec ведётся в ходе расчёта независимо от
            отрисовки; интервал задаётся в секундах модельного времени и не
            меняется при смене скорости. Скачивание доступно на паузе или после
            завершения.
          </p>
          {activeSession && (
            <p
              data-testid="simulation-recording-info"
              className="text-[10px] text-muted-foreground"
            >
              Применённый интервал записи: {recordingIntervalApplied} с модели.
            </p>
          )}
        </PanelSection>
      </fieldset>

      <div className="mt-3 space-y-3">
        <PanelSection title="Диагностика запуска">
          <section
            data-testid="simulation-diagnostics"
            className="space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                {statusHint}
              </span>
              {validation && (
                <Badge variant={validation.ready ? 'secondary' : 'destructive'}>
                  {validation.ready ? 'Запуск доступен' : 'Запуск заблокирован'}
                </Badge>
              )}
            </div>

            {missingGroupIds.length > 0 && (
              <div
                data-testid="missing-groups"
                className="space-y-1.5 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-[11px] text-destructive"
              >
                <p className="font-medium">
                  В локальной базе отсутствуют группы, на которые ссылается
                  расписание:
                </p>
                <ul className="space-y-0.5">
                  {missingGroupIds.map((groupId) => (
                    <li
                      key={groupId}
                      data-testid="missing-group-id"
                      className="font-mono"
                    >
                      {groupId}
                    </li>
                  ))}
                </ul>
                <p className="text-foreground">
                  Импортируйте недостающие группы JSON на странице «Группы»;
                  запуск заблокирован до их появления.
                </p>
                <Button asChild size="xs" variant="outline">
                  <a href="/groups">Перейти к группам</a>
                </Button>
              </div>
            )}

            {validation === null && (
              <p className="text-[11px] text-muted-foreground">
                Выберите сохранённую карту и её расписание, чтобы увидеть
                диагностику ссылок, конфликтов периода и параметров.
              </p>
            )}

            {validation !== null && (
              <>
                {missingDiagnostics.length > 0 && (
                  <ul className="space-y-1 text-[11px]">
                    {missingDiagnostics.map((diagnostic, index) => (
                      <li
                        key={`${diagnostic.code}-${index}`}
                        data-testid="simulation-diagnostic"
                        data-code={diagnostic.code}
                        className="rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-destructive"
                      >
                        <span className="mr-1 font-mono text-[10px]">
                          {diagnostic.code}
                        </span>
                        {diagnostic.message}
                      </li>
                    ))}
                  </ul>
                )}
                {generalIssues.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-destructive">
                    {generalIssues.map((issue, index) => (
                      <li
                        key={`${issue.code}-${issue.field ?? ''}-${index}`}
                        data-testid="simulation-issue"
                      >
                        {issue.field ? `${issue.field}: ` : ''}
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                )}
                {generalDiagnostics.length > 0 && (
                  <ul className="space-y-1 text-[11px]">
                    {generalDiagnostics.map((diagnostic, index) => (
                      <li
                        key={`${diagnostic.code}-${index}`}
                        data-testid="simulation-diagnostic"
                        data-code={diagnostic.code}
                        className={
                          diagnostic.severity === 'error'
                            ? 'rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-destructive'
                            : 'rounded border bg-muted/40 px-2 py-1 text-foreground'
                        }
                      >
                        <span className="mr-1 font-mono text-[10px]">
                          {diagnostic.code}
                        </span>
                        {diagnostic.message}
                      </li>
                    ))}
                  </ul>
                )}
                {validation.ready && (
                  <p className="text-[11px] text-muted-foreground">
                    Ошибок и конфликтов за выбранный период не найдено.
                  </p>
                )}
              </>
            )}

            {storageDiagnostics.length > 0 && (
              <ul className="max-h-28 space-y-1 overflow-y-auto text-[11px] text-destructive">
                {storageDiagnostics.map((diagnostic, index) => (
                  <li key={`${diagnostic.table}-${diagnostic.recordId ?? index}`}>
                    {diagnostic.message}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </PanelSection>

        <PanelSection title="Управление экспериментом">
          <section data-testid="simulation-controls" className="space-y-2">
            {!activeSession ? (
              <div className="space-y-1">
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  data-testid="simulation-launch-button"
                  onClick={() => void workspace.launch()}
                  disabled={!canLaunch || !controller}
                  title={
                    !validation
                      ? 'Выберите карту и расписание'
                      : !validation.ready
                        ? 'Запуск заблокирован диагностикой'
                        : undefined
                  }
                >
                  Запустить
                </Button>
                {!validation?.ready && (
                  <p className="text-[10px] text-muted-foreground">
                    Задание не отправляется в Worker, пока проверка запуска не
                    пройдена.
                  </p>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {status === 'preparing' && (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    data-testid="simulation-cancel-button"
                    onClick={() => void workspace.cancelPreparation()}
                    disabled={actionPending !== null}
                  >
                    Отменить подготовку
                  </Button>
                )}
                {status === 'running' && (
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    data-testid="simulation-pause-button"
                    onClick={() => void workspace.pause()}
                    disabled={actionPending !== null}
                  >
                    Пауза
                  </Button>
                )}
                {status === 'paused' && (
                  <Button
                    type="button"
                    size="xs"
                    data-testid="simulation-resume-button"
                    onClick={() => void workspace.resume()}
                    disabled={actionPending !== null}
                  >
                    Продолжить
                  </Button>
                )}
                {status !== 'preparing' && (
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    data-testid="simulation-reset-button"
                    onClick={workspace.requestReset}
                    disabled={actionPending !== null}
                  >
                    Сбросить…
                  </Button>
                )}
              </div>
            )}

            <div className="space-y-1">
              <div className="text-[11px] text-muted-foreground">
                Скорость расчёта
              </div>
              <div
                role="group"
                aria-label="Скорость расчёта"
                className="grid grid-cols-4 gap-1"
              >
                {SIMULATION_SPEEDS.map((value) => (
                  <Button
                    key={value}
                    type="button"
                    size="xs"
                    variant={workspace.speed === value ? 'default' : 'outline'}
                    aria-pressed={workspace.speed === value}
                    data-speed={String(value)}
                    disabled={
                      !activeSession ||
                      status === 'failed' ||
                      !activeSession.renderEnabled
                    }
                    onClick={() => void workspace.setSpeed(value)}
                  >
                    {formatSpeedLabel(value)}
                  </Button>
                ))}
              </div>
              {activeSession && !activeSession.renderEnabled && (
                <p
                  data-testid="simulation-max-fast-note"
                  className="text-[10px] text-muted-foreground"
                >
                  Режим максимально быстрого headless-расчёта без ограничения
                  скорости: множитель не применяется, кадры отрисовки и толпа
                  не рисуются.
                </p>
              )}
            </div>

            {activeSession &&
              !activeSession.renderEnabled &&
              status === 'paused' && (
                <div
                  data-testid="simulation-paused-snapshot"
                  className="space-y-1.5 rounded-md border bg-muted/30 p-2 text-[10px] text-muted-foreground"
                >
                  <div className="font-medium text-foreground">
                    Снимок на паузе доступен
                  </div>
                  {snapshot ? (
                    <div>
                      Шаг {snapshot.step} · модельное время{' '}
                      {workspace.modelTimeLabel} · агентов {snapshot.count} ·
                      точек {snapshot.points.length}
                    </div>
                  ) : (
                    <div>Ожидание принудительного снимка Worker…</div>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="secondary"
                      data-testid="simulation-toggle-paused-snapshot"
                      onClick={onTogglePausedSnapshot}
                      disabled={!snapshot || !onTogglePausedSnapshot}
                    >
                      {pausedSnapshotVisible
                        ? 'Скрыть снимок на паузе'
                        : 'Показать снимок на паузе'}
                    </Button>
                    <span>
                      Снимок показывается только по явному действию на паузе.
                    </span>
                  </div>
                </div>
              )}

            {activeSession && (
              <div
                data-testid="simulation-export-controls"
                className="space-y-1.5 rounded-md border bg-muted/30 p-2 text-[10px] text-muted-foreground"
              >
                <div className="font-medium text-foreground">
                  Результаты и запись
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    data-testid="simulation-recording-download"
                    onClick={() => void workspace.downloadCurrentRecording()}
                    disabled={recordingExportDisabled}
                    title={
                      recordingExportAvailable
                        ? 'Скачать .crowdrec'
                        : 'Скачивание записи доступно на паузе или после завершения'
                    }
                  >
                    {actionPending === 'recording'
                      ? 'Сохранение записи…'
                      : 'Скачать запись .crowdrec'}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    data-testid="simulation-analytics-export"
                    onClick={() => void workspace.exportAnalytics()}
                    disabled={analyticsExportDisabled}
                    title={
                      recordingExportAvailable
                        ? 'Экспортировать аналитику JSON'
                        : 'Экспорт аналитики доступен на паузе или после завершения'
                    }
                  >
                    {actionPending === 'analytics'
                      ? 'Экспорт аналитики…'
                      : 'Экспортировать аналитику JSON'}
                  </Button>
                  {recordingExportAvailable && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="simulation-research-export"
                      onClick={() => void workspace.exportResearch()}
                      disabled={recordingExportDisabled}
                      title="Скачать время переходов, опоздания и максимальные очереди по точкам"
                    >
                      {actionPending === 'research'
                        ? 'Экспорт статистики…'
                        : 'Статистика переходов CSV'}
                    </Button>
                  )}
                </div>
                <div>
                  Запись ведётся постоянно с интервалом{' '}
                  {recordingIntervalApplied} с модели.
                </div>
                {activeSession && (
                  <div data-testid="simulation-zone-count">
                    Зон аналитики в запуске: {workspace.zones.length} ·
                    интервал записи {recordingIntervalApplied} с
                  </div>
                )}
              </div>
            )}

            {activeSession && appliedSettings && (
              <div
                data-testid="simulation-applied"
                className="space-y-0.5 rounded-md border bg-muted/30 p-2 text-[10px] text-muted-foreground"
              >
                <div className="font-medium text-foreground">
                  Применённые параметры зафиксированы
                </div>
                <div>
                  Seed: {appliedSettings.seed} · шаг{' '}
                  {appliedSettings.stepFrequencyHz} Гц · ячейка{' '}
                  {appliedSettings.cellSizeM} м · соседи{' '}
                  {appliedSettings.neighborRadiusM} м / &lt;
                  {appliedSettings.neighborAngleDeg}° · веса{' '}
                  {appliedSettings.followWeight}/{appliedSettings.separationWeight}{' '}
                  · допуск {appliedSettings.overlapToleranceM} м · итераций{' '}
                  {appliedSettings.collisionIterations} · запас пути{' '}
                  {appliedSettings.pathTimeMargin}
                </div>
                <div>
                  Режим:{' '}
                  {activeSession.renderEnabled
                    ? 'с отрисовкой'
                    : 'максимально быстрый headless-расчёт без ограничения скорости и без отрисовки толпы'}
                </div>
              </div>
            )}
          </section>
        </PanelSection>

        {activeSession && (
          <PanelSection title="Прогресс">
            <section
              data-testid="simulation-progress-panel"
              className="space-y-2"
            >
              {status === 'preparing' && preparationProgress && (
                <div
                  data-testid="simulation-preparation-progress"
                  data-fraction={preparationProgress.fraction}
                  className="space-y-1"
                >
                  <div className="flex items-center justify-between text-[11px]">
                    <span>
                      Подготовка: {PREPARATION_PHASE_LABELS[preparationProgress.phase]}
                      {preparationProgress.goalPointId
                        ? ` (${preparationProgress.goalPointId})`
                        : ''}
                    </span>
                    <span>{formatPercent(preparationProgress.fraction)}</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Прогресс подготовки"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(preparationProgress.fraction * 100)}
                    className="h-1.5 overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className="h-full bg-primary transition-[width]"
                      style={{
                        width: `${Math.min(1, Math.max(0, preparationProgress.fraction)) * 100}%`,
                      }}
                    />
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    {preparationProgress.completed} / {preparationProgress.total}
                  </div>
                </div>
              )}
              <div
                data-testid="simulation-model-progress"
                data-step={modelStep}
                data-total={totalSteps}
                data-fraction={modelProgressFraction}
                className="space-y-1"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span>
                    Модельные шаги: {modelStep} / {totalSteps}
                  </span>
                  <span>{formatPercent(modelProgressFraction)}</span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Прогресс эксперимента"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(modelProgressFraction * 100)}
                  className="h-1.5 overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full bg-primary transition-[width]"
                    style={{
                      width: `${modelProgressFraction * 100}%`,
                    }}
                  />
                </div>
              </div>
              <div
                data-testid="simulation-unreachable-panel"
                className="text-[10px] text-muted-foreground"
              >
                Недоступных агентов: {unreachableAgentCount} · недостижимых
                целей: {unreachableGoalCount}
              </div>
              {snapshot && snapshot.points.length > 0 && (
                <ul
                  data-testid="simulation-points"
                  className="space-y-0.5 text-[10px] text-muted-foreground"
                >
                  {snapshot.points.map((point) => (
                    <li
                      key={point.pointId}
                      data-point-id={point.pointId}
                      data-occupancy={point.occupancy}
                      data-capacity={point.capacity}
                      data-entry-queue={point.entryQueueLength}
                      data-exit-queue={point.exitQueueLength}
                    >
                      {point.name}: занято {point.occupancy}/{point.capacity} ·
                      вход {point.entryQueueLength} · выход {point.exitQueueLength}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </PanelSection>
        )}

        {notice && (
          <div
            role={notice.tone === 'error' ? 'alert' : 'status'}
            data-testid="simulation-notice"
            className={cn(
              'rounded-md border p-2 text-[11px]',
              notice.tone === 'error' &&
                'border-destructive/40 bg-destructive/10 text-destructive',
              notice.tone === 'warning' &&
                'border-[var(--canvas-point)]/40 bg-[var(--canvas-point)]/10 text-foreground',
              (notice.tone === 'success' || notice.tone === 'info') &&
                'border-border bg-muted/50 text-foreground',
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <span>{notice.message}</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground"
                aria-label="Скрыть сообщение"
                onClick={workspace.dismissNotice}
              >
                ×
              </button>
            </div>
            {notice.issues && notice.issues.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {notice.issues.map((issue, index) => {
                  const field = 'path' in issue ? issue.path : issue.field
                  return (
                    <li key={`${field ?? ''}-${index}`}>
                      {field ? `${field}: ` : ''}
                      {issue.message}
                    </li>
                  )
                })}
              </ul>
            )}
            {notice.diagnostics && notice.diagnostics.length > 0 && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {notice.diagnostics.map((diagnostic, index) => (
                  <li key={`${diagnostic.code}-${index}`}>
                    {diagnostic.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <Separator className="my-3" />
      <p className="text-[10px] leading-relaxed text-muted-foreground">
        Во время эксперимента карта, группы, расписание, период и параметры
        модели зафиксированы. Скорости 0,25×–60× меняют число шагов за единицу
        реального времени, не меняя длительность модельного шага. В группах:{' '}
        {storedGroups.length} шт.
      </p>
    </aside>
  )
}
