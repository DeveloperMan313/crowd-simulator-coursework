import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { getFilterExpressionError } from '@/models/filter'
import type { RecurrenceRule, ScheduleRecord } from '@/models/schedule'
import {
  datePartOfLocalDateTime,
  epochDayFromDate,
  isValidLocalDate,
  isValidLocalDateTime,
  isValidLocalTime,
} from '@/models/time'
import { useEditorStore } from '@/state/editorStore'
import { generateScheduleRecordId } from './schedule-document-adapter'
import {
  addRecord,
  applyExperimentPeriod,
  isCrossMidnightInterval,
  removeRecord,
  setRecordDestinationPoint,
  setRecordGroup,
  setRecordInterval,
  setRecordRule,
  shiftExperimentEndForAutoStart,
  updateRecord,
} from './schedule-operations'
import {
  buildScheduleCalendarPreview,
  suggestInitialCalendarPage,
} from './schedule-calendar'
import { deriveSchedulePeriodFromRecords } from './schedule-period'
import {
  analyzeScheduleDraft,
  validateScheduleNameInput,
} from './schedule-validation'
import type { ScheduleDocumentsController } from './use-schedule-documents'

const inputClass =
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'
const checkboxClass = 'size-3.5 accent-[var(--primary)]'

const WEEKDAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] as const

const RULE_KIND_OPTIONS: Array<{ value: RecurrenceRule['kind']; label: string }> = [
  { value: 'date', label: 'Одна дата' },
  { value: 'daily', label: 'Ежедневно' },
  { value: 'weekdays', label: 'Дни недели' },
  { value: 'dateRange', label: 'Диапазон дат' },
  { value: 'filter', label: 'Фильтр (выражение)' },
]

function Field({
  label,
  children,
  error,
  className,
}: {
  label: string
  children: ReactNode
  error?: string
  className?: string
}) {
  return (
    <label
      className={
        className
          ? `grid min-w-0 gap-1 text-[11px] text-muted-foreground ${className}`
          : 'grid min-w-0 gap-1 text-[11px] text-muted-foreground'
      }
    >
      <span>{label}</span>
      {children}
      {error && <span className="text-[10px] text-destructive">{error}</span>}
    </label>
  )
}

function defaultDateForRule(experimentStart: string): string {
  const date = isValidLocalDateTime(experimentStart)
    ? experimentStart.slice(0, 10)
    : '2026-01-01'
  return isValidLocalDate(date) ? date : '2026-01-01'
}

function defaultRuleForKind(
  kind: RecurrenceRule['kind'],
  defaultDate: string,
): RecurrenceRule {
  switch (kind) {
    case 'date':
      return { kind: 'date', date: defaultDate }
    case 'daily':
      return { kind: 'daily' }
    case 'weekdays':
      return { kind: 'weekdays', weekdays: [1, 2, 3, 4, 5] }
    case 'dateRange':
      return { kind: 'dateRange', startDate: defaultDate, endDate: defaultDate }
    case 'filter':
      return { kind: 'filter', expression: 'weekday <= 5 && day % 2 == 0' }
  }
}

export function ScheduleWorkspace({
  documents,
}: {
  documents: ScheduleDocumentsController
}) {
  const draft = documents.draft
  const [nameError, setNameError] = useState<string | null>(null)
  const [periodError, setPeriodError] = useState<string | null>(null)
  const [periodMessage, setPeriodMessage] = useState<string | null>(null)
  const [manualPeriodDraftId, setManualPeriodDraftId] = useState<string | null>(
    null,
  )
  const [autoPeriodEndDraftId, setAutoPeriodEndDraftId] = useState<
    string | null
  >(null)
  const [calendarPageOverride, setCalendarPageOverride] = useState<
    number | null
  >(null)
  const [calendarJumpDate, setCalendarJumpDate] = useState('')
  const [calendarJumpError, setCalendarJumpError] = useState<string | null>(null)

  useEffect(() => {
    setCalendarPageOverride(null)
    setCalendarJumpError(null)
  }, [draft?.id, draft?.experiment.start, draft?.experiment.end])

  // Признак auto-конца задаётся действием: только у нового черновика до
  // ручной правки/применения периода конец следует за началом.
  useEffect(() => {
    if (!draft) {
      setAutoPeriodEndDraftId(null)
      return
    }
    if (documents.autoPeriodSuggestion) {
      setAutoPeriodEndDraftId((current) =>
        current === draft.id ? current : draft.id,
      )
    } else {
      setAutoPeriodEndDraftId(null)
    }
  }, [draft?.id, documents.autoPeriodSuggestion])

  // Поля имени и периода привязаны прямо к черновику: правка не теряется при
  // общем сохранении, уходе или импорте с тем же ID.
  useEffect(() => {
    setNameError(null)
    setPeriodError(null)
    setPeriodMessage(null)
  }, [draft])

  const map = draft
    ? documents.storedMaps.find((item) => item.id === draft.mapId) ?? null
    : null
  const groups = documents.storedGroups
  const storedMaps = documents.storedMaps

  const analysis = useMemo(
    () =>
      draft
        ? analyzeScheduleDraft(draft, { map, groups })
        : null,
    [draft, map, groups],
  )
  const requestedCalendarPage =
    calendarPageOverride ??
    (draft ? suggestInitialCalendarPage(draft) : 0)
  const preview = useMemo(
    () =>
      draft
        ? buildScheduleCalendarPreview(draft, {
            page: requestedCalendarPage,
          })
        : null,
    [draft, requestedCalendarPage],
  )
  const periodSuggestion = useMemo(
    () => (draft ? deriveSchedulePeriodFromRecords(draft) : null),
    [draft],
  )

  // Автоподстановка периода по конечным записям включается только для нового
  // черновика и не затирает ручные правки или значения загруженного расписания.
  useEffect(() => {
    if (!draft) return
    if (!documents.autoPeriodSuggestion) return
    if (manualPeriodDraftId === draft.id) return
    const suggestion = deriveSchedulePeriodFromRecords(draft)
    if (!suggestion.ok) return
    setAutoPeriodEndDraftId(null)
    if (
      draft.experiment.start === suggestion.start &&
      draft.experiment.end === suggestion.end
    ) {
      return
    }
    const store = useEditorStore.getState()
    if (!store.schedules.draft || store.schedules.draft.id !== draft.id) return
    store.updateScheduleDraft((schedule) => ({
      ...schedule,
      experiment: { start: suggestion.start, end: suggestion.end },
    }))
  }, [draft, documents.autoPeriodSuggestion, manualPeriodDraftId])

  if (!draft || !analysis || !preview) {
    return (
      <div
        data-testid="schedule-workspace"
        data-schedule-id=""
        data-records="0"
        className="mx-auto flex w-full max-w-6xl flex-col gap-3"
      >
        <div className="rounded-lg border border-dashed bg-card p-6 text-sm text-muted-foreground">
          Расписание не открыто: создайте новое, откройте сохранённое или
          импортируйте JSON. Для расписания нужна карта; группы привязываются по
          ID.
        </div>
      </div>
    )
  }

  const updateDraft = (
    updater: (
      schedule: NonNullable<typeof draft>,
    ) => NonNullable<typeof draft>,
  ): void => {
    if (!useEditorStore.getState().schedules.draft) return
    useEditorStore.getState().updateScheduleDraft(updater)
  }

  const currentDraft = (): NonNullable<typeof draft> | null =>
    useEditorStore.getState().schedules.draft

  const handleNameChange = (value: string): void => {
    setNameError(null)
    updateDraft((schedule) =>
      schedule.name === value ? schedule : { ...schedule, name: value },
    )
  }

  const handleNameSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const current = currentDraft()
    if (!current) return
    const result = validateScheduleNameInput(current.name)
    if (!result.ok) {
      setNameError(result.message)
      return
    }
    setNameError(null)
    updateDraft((schedule) => ({ ...schedule, name: result.name }))
  }

  const markManualPeriod = (): void => {
    const current = currentDraft()
    if (current) setManualPeriodDraftId(current.id)
  }

  const handlePeriodStartChange = (value: string): void => {
    const current = currentDraft()
    if (!current) return
    setPeriodError(null)
    setPeriodMessage(null)
    markManualPeriod()
    const autoEnd = autoPeriodEndDraftId === current.id
    const nextEnd = shiftExperimentEndForAutoStart(
      current.experiment.end,
      value,
      autoEnd,
    )
    useEditorStore.getState().updateScheduleDraft((schedule) => ({
      ...schedule,
      experiment: { ...schedule.experiment, start: value, end: nextEnd },
    }))
  }

  const handlePeriodEndChange = (value: string): void => {
    setPeriodError(null)
    setPeriodMessage(null)
    markManualPeriod()
    setAutoPeriodEndDraftId(null)
    updateDraft((schedule) => ({
      ...schedule,
      experiment: { ...schedule.experiment, end: value },
    }))
  }

  const handlePeriodSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const current = currentDraft()
    if (!current) return
    setManualPeriodDraftId(current.id)
    setAutoPeriodEndDraftId(null)
    const result = applyExperimentPeriod(
      current,
      current.experiment.start,
      current.experiment.end,
    )
    if (!result.ok) {
      setPeriodError(result.message)
      return
    }
    setPeriodError(null)
    setPeriodMessage(null)
    useEditorStore.getState().updateScheduleDraft(() => result.schedule)
  }

  const handlePeriodFromSchedule = (): void => {
    const current = currentDraft()
    if (!current) return
    const suggestion = deriveSchedulePeriodFromRecords(current)
    if (!suggestion.ok) {
      setPeriodError(null)
      setPeriodMessage(`Период не изменён: ${suggestion.message}`)
      return
    }
    setPeriodError(null)
    setPeriodMessage(null)
    setManualPeriodDraftId(null)
    setAutoPeriodEndDraftId(null)
    useEditorStore.getState().updateScheduleDraft((schedule) => ({
      ...schedule,
      experiment: { start: suggestion.start, end: suggestion.end },
    }))
  }

  const handleAddRecord = (): void => {
    const current = currentDraft()
    if (!current) return
    if (current.groupBindings.length === 0) return
    const recordId = generateScheduleRecordId(
      current.records.map((record) => record.id),
    )
    useEditorStore
      .getState()
      .updateScheduleDraft((schedule) => addRecord(schedule, recordId))
  }

  const handleDeleteRecord = (recordId: string): void => {
    updateDraft((schedule) => removeRecord(schedule, recordId))
  }

  const goToCalendarPage = (page: number): void => {
    if (!preview) return
    const next = Math.min(
      preview.pageCount - 1,
      Math.max(0, Math.trunc(page)),
    )
    setCalendarPageOverride(next)
  }

  const handleCalendarJump = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!preview || preview.totalDays === 0) {
      setCalendarJumpError('Период запуска некорректен')
      return
    }
    const raw = calendarJumpDate.trim()
    if (!isValidLocalDate(raw)) {
      setCalendarJumpError('Укажите дату в формате ГГГГ-ММ-ДД')
      return
    }
    const periodStartDay = epochDayFromDate(
      datePartOfLocalDateTime(draft.experiment.start),
    )
    const periodEndDay = epochDayFromDate(
      datePartOfLocalDateTime(draft.experiment.end),
    )
    const targetDay = epochDayFromDate(raw)
    if (targetDay < periodStartDay || targetDay > periodEndDay) {
      setCalendarJumpError('Дата вне периода запуска')
      return
    }
    const page = Math.floor(
      (targetDay - periodStartDay) / preview.pageSize,
    )
    setCalendarJumpError(null)
    setCalendarPageOverride(Math.min(preview.pageCount - 1, Math.max(0, page)))
  }

  const handleRecordGroupChange = (recordId: string, groupId: string): void => {
    updateDraft((schedule) => setRecordGroup(schedule, recordId, groupId))
  }

  const handleDestinationChange = (
    recordId: string,
    destinationPointId: string,
  ): void => {
    updateDraft((schedule) =>
      setRecordDestinationPoint(schedule, recordId, destinationPointId),
    )
  }

  const handleTimeChange = (
    recordId: string,
    field: 'start' | 'end',
    value: string,
  ): void => {
    if (!isValidLocalTime(value)) return
    updateDraft((schedule) => setRecordInterval(schedule, recordId, field, value))
  }

  const handleRuleKindChange = (
    record: ScheduleRecord,
    kind: RecurrenceRule['kind'],
  ): void => {
    const defaultDate = defaultDateForRule(draft.experiment.start)
    updateDraft((schedule) =>
      setRecordRule(schedule, record.id, defaultRuleForKind(kind, defaultDate)),
    )
  }

  const handleRuleUpdate = (
    recordId: string,
    updater: (rule: RecurrenceRule) => RecurrenceRule,
  ): void => {
    updateDraft((schedule) =>
      updateRecord(schedule, recordId, (record) => ({
        ...record,
        rule: updater(record.rule),
      })),
    )
  }

  const toggleWeekday = (recordId: string, rule: RecurrenceRule, day: number): void => {
    const current = rule.kind === 'weekdays' ? rule.weekdays : []
    const next = current.includes(day)
      ? current.filter((value) => value !== day)
      : [...current, day].sort((left, right) => left - right)
    handleRuleUpdate(recordId, () => ({ kind: 'weekdays', weekdays: next }))
  }

  const points = map?.points ?? []
  const boundGroupIds = new Set(draft.groupBindings.map((binding) => binding.groupId))

  return (
    <div
      data-testid="schedule-workspace"
      data-schedule-id={draft.id}
      data-map-id={draft.mapId}
      data-records={draft.records.length}
      data-can-save={analysis.canSave ? 'true' : 'false'}
      className="mx-auto flex w-full max-w-6xl flex-col gap-3"
    >
      <section className="space-y-2 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold tracking-tight">
              {draft.name}
            </h2>
            <p
              className="font-mono text-[11px] text-muted-foreground"
              data-testid="schedule-id"
            >
              ID: {draft.id} · Карта: {draft.mapId}
            </p>
          </div>
          <div className="text-right text-[11px] text-muted-foreground">
            <div className="text-sm font-semibold text-foreground">
              {draft.records.length} записей · {draft.groupBindings.length} групп
            </div>
            <div>{map ? `Карта «${map.name}» · ${map.points.length} точек` : 'Карта не найдена'}</div>
          </div>
        </div>

        <form
          noValidate
          className="flex flex-wrap items-end gap-1.5"
          onSubmit={handleNameSubmit}
        >
          <Field
            label="Имя расписания"
            error={nameError ?? undefined}
            className="min-w-[12rem] flex-1"
          >
            <input
              aria-label="Имя расписания"
              aria-invalid={Boolean(nameError)}
              className={inputClass}
              value={draft.name}
              onChange={(event) => handleNameChange(event.target.value)}
            />
          </Field>
          <Button type="submit" size="xs" variant="secondary">
            Применить имя
          </Button>
        </form>

        <form
          noValidate
          className="space-y-1.5 rounded-md border border-dashed p-2"
          onSubmit={handlePeriodSubmit}
        >
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
            <Field label="Начало эксперимента">
              <input
                aria-label="Начало эксперимента"
                className={inputClass}
                type="text"
                placeholder="ГГГГ-ММ-ДДTЧЧ:ММ"
                autoComplete="off"
                spellCheck={false}
                value={draft.experiment.start}
                onChange={(event) =>
                  handlePeriodStartChange(event.target.value)
                }
              />
            </Field>
            <Field label="Конец эксперимента" error={periodError ?? undefined}>
              <input
                aria-label="Конец эксперимента"
                aria-invalid={Boolean(periodError)}
                className={inputClass}
                type="text"
                placeholder="ГГГГ-ММ-ДДTЧЧ:ММ"
                autoComplete="off"
                spellCheck={false}
                value={draft.experiment.end}
                onChange={(event) =>
                  handlePeriodEndChange(event.target.value)
                }
              />
            </Field>
            <div className="flex flex-wrap gap-1.5">
              <Button type="submit" size="xs" variant="secondary">
                Применить период
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={handlePeriodFromSchedule}
                disabled={documents.busy}
              >
                По расписанию
              </Button>
            </div>
          </div>
          <p className="text-[10px] text-muted-foreground">
            Для нового расписания период подставляется по фактическим записям,
            если все правила конечные (одна дата или диапазон дат). Ручные
            правки и период загруженного расписания не перезаписываются; кнопка
            «По расписанию» пересчитывает диапазон явно.
          </p>
          {periodSuggestion && (
            <p
              className="text-[10px] text-muted-foreground"
              data-testid="schedule-period-suggestion"
            >
              {periodSuggestion.ok
                ? `По записям: ${periodSuggestion.start} — ${periodSuggestion.end}`
                : periodSuggestion.message}
            </p>
          )}
          {periodMessage && (
            <p
              role="status"
              className="text-[10px] text-[var(--canvas-point)]"
              data-testid="schedule-period-status"
            >
              {periodMessage}
            </p>
          )}
        </form>
      </section>

      <section
        className="space-y-2 rounded-lg border bg-card p-3"
        data-testid="schedule-diagnostics"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Диагностика периода и ссылок</h3>
          {analysis.canSave ? (
            <Badge variant="secondary">Сохранение доступно</Badge>
          ) : (
            <Badge variant="destructive">Сохранение заблокировано</Badge>
          )}
        </div>
        {analysis.issues.length === 0 && analysis.diagnostics.length === 0 && (
          <p className="text-[11px] text-muted-foreground">
            Структурных ошибок и конфликтов в периоде не найдено.
          </p>
        )}
        {analysis.issues.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-destructive">
            {analysis.issues.map((issue, index) => (
              <li key={`${issue.path}-${index}`} data-testid="schedule-issue">
                {issue.path ? `${issue.path}: ` : ''}
                {issue.message}
              </li>
            ))}
          </ul>
        )}
        {analysis.diagnostics.length > 0 && (
          <ul className="space-y-1 text-[11px]">
            {analysis.diagnostics.map((diagnostic, index) => (
              <li
                key={`${diagnostic.code}-${index}`}
                data-testid="schedule-diagnostic"
                data-code={diagnostic.code}
                className={
                  diagnostic.severity === 'error'
                    ? 'rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-destructive'
                    : 'rounded border bg-muted/40 px-2 py-1 text-foreground'
                }
              >
                <span className="mr-1 font-mono text-[10px]">{diagnostic.code}</span>
                {diagnostic.message}
              </li>
            ))}
          </ul>
        )}
        {!analysis.canSave && analysis.saveBlockReasons.length > 0 && (
          <p
            className="text-[11px] text-destructive"
            data-testid="schedule-save-block-reason"
          >
            {analysis.saveBlockReasons[0]}
          </p>
        )}
      </section>

      <section className="space-y-2 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Записи расписания</h3>
            <p className="text-[11px] text-muted-foreground">
              Точка назначения и локальный интервал 24-часового времени; конец
              раньше начала означает следующий календарный день.
            </p>
          </div>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            onClick={handleAddRecord}
            disabled={draft.groupBindings.length === 0 || documents.busy}
            title="Сначала привяжите группу"
          >
            Добавить запись
          </Button>
        </div>

        {draft.groupBindings.length === 0 && (
          <p className="rounded-md border border-dashed p-3 text-[11px] text-muted-foreground">
            Чтобы добавить запись, привяжите группу в левой панели.
          </p>
        )}

        {draft.records.length === 0 ? (
          <p className="rounded-md border border-dashed p-3 text-[11px] text-muted-foreground">
            Записей пока нет. Добавьте интервал пребывания в помещении.
          </p>
        ) : (
          <div className="space-y-2">
            {draft.records.map((record) => {
              const recordGroup = groups.find(
                (group) => group.id === record.groupId,
              )
              const destinationMissing =
                record.destinationPointId !== '' &&
                !points.some((point) => point.id === record.destinationPointId)
              const crossing = isCrossMidnightInterval(record.interval)
              const filterError =
                record.rule.kind === 'filter'
                  ? getFilterExpressionError(record.rule.expression)
                  : null
              return (
                <article
                  key={record.id}
                  data-testid="schedule-record"
                  data-record-id={record.id}
                  className="space-y-2 rounded-md border bg-muted/20 p-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-foreground">
                        Запись{' '}
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {record.id}
                        </span>
                      </div>
                      {crossing && (
                        <div
                          className="text-[10px] text-[var(--canvas-point)]"
                          data-testid="cross-midnight-note"
                        >
                          Интервал переходит через полночь (следующий день).
                        </div>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="destructive"
                      aria-label={`Удалить запись ${record.id}`}
                      onClick={() => handleDeleteRecord(record.id)}
                      disabled={documents.busy}
                    >
                      Удалить
                    </Button>
                  </div>

                  <div className="grid gap-1.5 md:grid-cols-2">
                    <Field label="Группа">
                      <select
                        aria-label={`Группа записи ${record.id}`}
                        className={inputClass}
                        value={record.groupId}
                        onChange={(event) =>
                          handleRecordGroupChange(
                            record.id,
                            event.target.value,
                          )
                        }
                        disabled={documents.busy}
                      >
                        {!boundGroupIds.has(record.groupId) && (
                          <option value={record.groupId}>
                            Группа вне привязок: {record.groupId}
                          </option>
                        )}
                        {draft.groupBindings.map((binding) => {
                          const group = groups.find(
                            (item) => item.id === binding.groupId,
                          )
                          return (
                            <option key={binding.groupId} value={binding.groupId}>
                              {group
                                ? `${group.name} · ${group.id}`
                                : `Группа отсутствует: ${binding.groupId}`}
                            </option>
                          )
                        })}
                      </select>
                    </Field>
                    <Field label="Точка назначения">
                      <select
                        aria-label={`Точка назначения ${record.id}`}
                        className={inputClass}
                        value={record.destinationPointId}
                        onChange={(event) =>
                          handleDestinationChange(
                            record.id,
                            event.target.value,
                          )
                        }
                        disabled={documents.busy}
                      >
                        <option value="">Не выбрана</option>
                        {destinationMissing && (
                          <option value={record.destinationPointId}>
                            Отсутствует: {record.destinationPointId}
                          </option>
                        )}
                        {points.map((point) => (
                          <option key={point.id} value={point.id}>
                            {point.name} · {point.id}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Начало интервала">
                      <input
                        aria-label={`Начало интервала ${record.id}`}
                        className={inputClass}
                        type="time"
                        value={record.interval.start}
                        onChange={(event) =>
                          handleTimeChange(
                            record.id,
                            'start',
                            event.target.value,
                          )
                        }
                        disabled={documents.busy}
                      />
                    </Field>
                    <Field label="Конец интервала">
                      <input
                        aria-label={`Конец интервала ${record.id}`}
                        className={inputClass}
                        type="time"
                        value={record.interval.end}
                        onChange={(event) =>
                          handleTimeChange(record.id, 'end', event.target.value)
                        }
                        disabled={documents.busy}
                      />
                    </Field>
                  </div>

                  <div className="grid gap-1.5 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                    <Field label="Правило">
                      <select
                        aria-label={`Тип правила ${record.id}`}
                        className={inputClass}
                        value={record.rule.kind}
                        onChange={(event) =>
                          handleRuleKindChange(
                            record,
                            event.target.value as RecurrenceRule['kind'],
                          )
                        }
                        disabled={documents.busy}
                      >
                        {RULE_KIND_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </Field>

                    <div className="min-w-0">
                      {record.rule.kind === 'date' && (
                        <Field label="Дата">
                          <input
                            aria-label={`Дата записи ${record.id}`}
                            className={inputClass}
                            type="text"
                            placeholder="ГГГГ-ММ-ДД"
                            autoComplete="off"
                            spellCheck={false}
                            value={record.rule.date}
                            onChange={(event) => {
                              const value = event.target.value
                              handleRuleUpdate(record.id, () => ({
                                kind: 'date',
                                date: value,
                              }))
                            }}
                            disabled={documents.busy}
                          />
                        </Field>
                      )}

                      {record.rule.kind === 'daily' && (
                        <p className="pt-5 text-[11px] text-muted-foreground">
                          Каждый календарный день периода запуска.
                        </p>
                      )}

                      {record.rule.kind === 'weekdays' && (
                        <div className="space-y-1">
                          <span className="text-[11px] text-muted-foreground">
                            Дни недели (1 — понедельник, 7 — воскресенье)
                          </span>
                          <div className="flex flex-wrap gap-2 pt-1">
                            {WEEKDAY_LABELS.map((label, index) => {
                              const day = index + 1
                              const checked = record.rule.kind === 'weekdays' &&
                                record.rule.weekdays.includes(day)
                              return (
                                <label
                                  key={day}
                                  className="flex items-center gap-1 text-[11px] text-foreground"
                                >
                                  <input
                                    type="checkbox"
                                    className={checkboxClass}
                                    aria-label={`День недели ${label} записи ${record.id}`}
                                    checked={checked}
                                    onChange={() =>
                                      toggleWeekday(record.id, record.rule, day)
                                    }
                                    disabled={documents.busy}
                                  />
                                  {label}
                                </label>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      {record.rule.kind === 'dateRange' && (
                        <div className="grid gap-1.5 sm:grid-cols-2">
                          <Field label="Начало диапазона">
                            <input
                              aria-label={`Начало диапазона ${record.id}`}
                              className={inputClass}
                              type="text"
                              placeholder="ГГГГ-ММ-ДД"
                              autoComplete="off"
                              spellCheck={false}
                              value={record.rule.startDate}
                              onChange={(event) => {
                                const value = event.target.value
                                handleRuleUpdate(record.id, (rule) =>
                                  rule.kind === 'dateRange'
                                    ? { ...rule, startDate: value }
                                    : rule,
                                )
                              }}
                              disabled={documents.busy}
                            />
                          </Field>
                          <Field label="Конец диапазона">
                            <input
                              aria-label={`Конец диапазона ${record.id}`}
                              className={inputClass}
                              type="text"
                              placeholder="ГГГГ-ММ-ДД"
                              autoComplete="off"
                              spellCheck={false}
                              value={record.rule.endDate}
                              onChange={(event) => {
                                const value = event.target.value
                                handleRuleUpdate(record.id, (rule) =>
                                  rule.kind === 'dateRange'
                                    ? { ...rule, endDate: value }
                                    : rule,
                                )
                              }}
                              disabled={documents.busy}
                            />
                          </Field>
                        </div>
                      )}

                      {record.rule.kind === 'filter' && (
                        <div className="space-y-1">
                          <Field label="Безопасное выражение фильтра">
                            <input
                              aria-label={`Выражение фильтра ${record.id}`}
                              aria-invalid={Boolean(filterError)}
                              className={inputClass}
                              placeholder="weekday <= 5 && day % 2 == 0"
                              value={record.rule.expression}
                              onChange={(event) => {
                                const expression = event.target.value
                                handleRuleUpdate(record.id, () => ({
                                  kind: 'filter',
                                  expression,
                                }))
                              }}
                              disabled={documents.busy}
                            />
                          </Field>
                          {filterError && (
                            <p
                              role="alert"
                              className="text-[10px] text-destructive"
                              data-testid="filter-expression-error"
                            >
                              {filterError}
                            </p>
                          )}
                          <p className="text-[10px] text-muted-foreground">
                            Доступны только year, month, day, weekday, числа,
                            true/false, скобки и арифметико-логические операторы.
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  {recordGroup && (
                    <p className="text-[10px] text-muted-foreground">
                      Группа «{recordGroup.name}» · активны первые{' '}
                      {draft.groupBindings.find(
                        (binding) => binding.groupId === recordGroup.id,
                      )?.count ?? 0}{' '}
                      из {recordGroup.members.length}
                    </p>
                  )}
                </article>
              )
            })}
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">Плитки дней</h3>
            <p className="text-[11px] text-muted-foreground">
              Интервалы после применения правил на период запуска; переход через
              полночь относится к дате начала записи.
            </p>
          </div>
          <span className="text-[11px] text-muted-foreground">
            Дней в периоде: {preview.totalDays}
          </span>
        </div>

        {preview.truncated && (
          <div
            className="space-y-2 rounded-md border bg-muted/40 px-2 py-1.5 text-[11px] text-muted-foreground"
            data-testid="day-tiles-truncated"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span data-testid="day-tiles-page">
                Страница {preview.page + 1} из {preview.pageCount} · дни{' '}
                {preview.pageStartDate} — {preview.pageEndDate} · всего дней:{' '}
                {preview.totalDays}
              </span>
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={preview.page <= 0}
                  onClick={() => goToCalendarPage(preview.page - 1)}
                >
                  Назад
                </Button>
                <label className="flex items-center gap-1">
                  <span>Стр.</span>
                  <input
                    aria-label="Страница плиток дней"
                    className="h-6 w-14 rounded-md border border-input bg-background px-1 text-center text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                    type="number"
                    min="1"
                    max={preview.pageCount}
                    value={preview.page + 1}
                    onChange={(event) => {
                      const value = Number(event.target.value)
                      if (Number.isFinite(value)) goToCalendarPage(value - 1)
                    }}
                  />
                  <span>из {preview.pageCount}</span>
                </label>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={preview.page >= preview.pageCount - 1}
                  onClick={() => goToCalendarPage(preview.page + 1)}
                >
                  Вперёд
                </Button>
              </div>
            </div>
            <form
              className="flex flex-wrap items-center gap-1.5"
              onSubmit={handleCalendarJump}
            >
              <input
                aria-label="Дата перехода"
                className="h-7 w-40 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                type="text"
                placeholder="ГГГГ-ММ-ДД"
                autoComplete="off"
                spellCheck={false}
                value={calendarJumpDate}
                onChange={(event) => {
                  setCalendarJumpDate(event.target.value)
                  setCalendarJumpError(null)
                }}
              />
              <Button type="submit" size="xs" variant="outline">
                Перейти к дате
              </Button>
              {calendarJumpError && (
                <span role="alert" className="text-[10px] text-destructive">
                  {calendarJumpError}
                </span>
              )}
            </form>
          </div>
        )}

        {preview.days.length === 0 ? (
          <p className="rounded-md border border-dashed p-3 text-[11px] text-muted-foreground">
            Период запуска некорректен — плитки дней не построены.
          </p>
        ) : (
          <div
            className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3"
            data-testid="day-tiles"
          >
            {preview.days.map((day) => (
              <article
                key={day.date}
                data-testid="day-tile"
                data-date={day.date}
                className="space-y-1.5 rounded-md border bg-background p-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold">{day.date}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {WEEKDAY_LABELS[day.weekday - 1] ?? day.weekday}
                  </span>
                </div>
                {day.occurrences.length === 0 ? (
                  <p className="text-[10px] text-muted-foreground">
                    Нет интервалов
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {day.occurrences.map((occurrence, index) => {
                      const group = groups.find(
                        (item) => item.id === occurrence.groupId,
                      )
                      const point = points.find(
                        (item) => item.id === occurrence.destinationPointId,
                      )
                      const destinationLabel =
                        occurrence.destinationPointId === ''
                          ? 'Точка не выбрана'
                          : point
                            ? `${point.name} · ${point.id}`
                            : `Точка отсутствует: ${occurrence.destinationPointId}`
                      return (
                        <li
                          key={`${occurrence.recordId}-${index}`}
                          data-testid="day-occurrence"
                          data-record-id={occurrence.recordId}
                          className="rounded bg-muted/50 px-1.5 py-1 text-[10px]"
                        >
                          <div className="font-mono font-medium text-foreground">
                            {occurrence.start}–{occurrence.end}
                            {occurrence.crossesMidnight ? ' (+1 день)' : ''}
                          </div>
                          <div className="truncate text-muted-foreground">
                            {group
                              ? group.name
                              : `Группа отсутствует: ${occurrence.groupId}`}{' '}
                            → {destinationLabel}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-1 rounded-lg border bg-card p-3">
        <h3 className="text-sm font-semibold">Параметры расписания</h3>
        <p className="text-[11px] text-muted-foreground">
          Запас времени пути: {draft.settings.pathTimeMargin} (хранится в
          расписании; глобальные параметры эксперимента его не переопределяют).
        </p>
        {storedMaps.length === 0 && (
          <p className="text-[11px] text-destructive">
            В хранилище нет карт — создайте карту на /maps.
          </p>
        )}
      </section>
    </div>
  )
}
