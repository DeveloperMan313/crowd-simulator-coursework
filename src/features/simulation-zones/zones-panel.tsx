import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type {
  ZoneAnalyticsConfig,
  ZoneAnalyticsSummary,
} from '@/engine/analytics'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import { formatZoneMetricsSummary } from './metrics-format'
import {
  canEditZonesInPhase,
  zoneEditRequiresConfirmation,
  type SimulationZonesPhase,
  type ZonePendingAction,
  type ZoneToolMode,
} from './types'
import {
  validateZoneDraft,
  zoneToDraftFields,
  type ZoneDraftFields,
  type ZoneFieldErrors,
  type ZoneFieldKey,
} from './validation'
import { ZoneConfirmDialog } from './zone-confirm-dialog'

const inputClass =
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'

const EMPTY_FIELDS: ZoneDraftFields = {
  name: '',
  x: '',
  y: '',
  width: '',
  height: '',
  windowFrom: '',
  windowTo: '',
}

const PHASE_LABELS: Record<SimulationZonesPhase, string> = {
  setup: 'До старта',
  running: 'Идёт расчёт — только просмотр',
  paused: 'Пауза — правка и экспорт',
  completed: 'Расчёт завершён — только просмотр',
}

interface PendingZoneActionEntry {
  readonly id: number
  readonly action: ZonePendingAction
  readonly phaseEpoch: number
}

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
  testId,
  className,
}: {
  label: string
  children: ReactNode
  error?: string | null
  testId?: string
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
      {error && (
        <span
          className="text-[10px] text-destructive"
          data-testid={testId ? `${testId}-error` : undefined}
        >
          {error}
        </span>
      )}
    </label>
  )
}

function sameZoneConfig(
  a: ZoneAnalyticsConfig,
  b: ZoneAnalyticsConfig,
): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.rect.x === b.rect.x &&
    a.rect.y === b.rect.y &&
    a.rect.width === b.rect.width &&
    a.rect.height === b.rect.height &&
    a.observationWindow.from === b.observationWindow.from &&
    a.observationWindow.to === b.observationWindow.to
  )
}

export interface ZonesPanelProps {
  readonly phase: SimulationZonesPhase
  readonly zones: readonly ZoneAnalyticsConfig[]
  readonly summaries?: readonly ZoneAnalyticsSummary[]
  readonly selectedZoneId: string | null
  readonly mode: ZoneToolMode
  readonly currentModelTimeMs: number | null
  readonly busy?: boolean
  readonly className?: string
  readonly onSelectZone: (zoneId: string | null) => void
  readonly onModeChange: (mode: ZoneToolMode) => void
  readonly onCreateZone?: (
    config: ZoneAnalyticsConfig,
    currentModelTimeMs: number | null,
  ) => void | Promise<void>
  readonly onUpdateZone: (
    config: ZoneAnalyticsConfig,
    currentModelTimeMs: number | null,
  ) => void | Promise<void>
  readonly onDeleteZone: (
    zoneId: string,
    currentModelTimeMs: number | null,
  ) => void | Promise<void>
  readonly onExport?: () => void | Promise<void>
}

export function ZonesPanel({
  phase,
  zones,
  summaries = [],
  selectedZoneId,
  mode,
  currentModelTimeMs,
  busy = false,
  className,
  onSelectZone,
  onModeChange,
  onCreateZone,
  onUpdateZone,
  onDeleteZone,
  onExport,
}: ZonesPanelProps) {
  const editable = canEditZonesInPhase(phase)
  const requiresConfirmation = zoneEditRequiresConfirmation(phase)
  const selectedZone =
    zones.find((zone) => zone.id === selectedZoneId) ?? null
  const summary =
    summaries.find((item) => item.config.id === selectedZone?.id) ?? null

  const [fields, setFields] = useState<ZoneDraftFields>(() =>
    selectedZone ? zoneToDraftFields(selectedZone) : EMPTY_FIELDS,
  )
  const [errors, setErrors] = useState<ZoneFieldErrors>({})
  const [pendingState, setPendingState] =
    useState<PendingZoneActionEntry | null>(null)
  const pendingRef = useRef<PendingZoneActionEntry | null>(null)
  const nextPendingIdRef = useRef(0)

  const phaseRef = useRef({ phase, epoch: 0 })
  if (phaseRef.current.phase !== phase) {
    phaseRef.current = {
      phase,
      epoch: phaseRef.current.epoch + 1,
    }
  }

  const selectedKey = selectedZone
    ? [
        selectedZone.id,
        selectedZone.name,
        selectedZone.rect.x,
        selectedZone.rect.y,
        selectedZone.rect.width,
        selectedZone.rect.height,
        selectedZone.observationWindow.from,
        selectedZone.observationWindow.to,
      ].join('|')
    : ''

  useEffect(() => {
    setFields(selectedZone ? zoneToDraftFields(selectedZone) : EMPTY_FIELDS)
    setErrors({})
  }, [selectedKey])

  const stagePendingAction = (
    action: ZonePendingAction,
    phaseEpoch: number,
  ): void => {
    const entry: PendingZoneActionEntry = {
      id: nextPendingIdRef.current + 1,
      action,
      phaseEpoch,
    }
    nextPendingIdRef.current = entry.id
    pendingRef.current = entry
    setPendingState(entry)
  }

  const clearPendingAction = (expectedId?: number): boolean => {
    const current = pendingRef.current
    if (expectedId !== undefined && current?.id !== expectedId) return false
    pendingRef.current = null
    setPendingState(null)
    return true
  }

  useEffect(() => {
    const entry = pendingRef.current
    if (entry && entry.phaseEpoch !== phaseRef.current.epoch) {
      clearPendingAction(entry.id)
    }
  }, [phase])

  const setField = (key: ZoneFieldKey, value: string): void => {
    setFields((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!current[key]) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  const activePendingAction =
    pendingState &&
    pendingState.id === pendingRef.current?.id &&
    pendingState.phaseEpoch === phaseRef.current.epoch &&
    editable &&
    requiresConfirmation
      ? pendingState.action
      : null
  const boundPendingId =
    activePendingAction && pendingState ? pendingState.id : null

  const handleSave = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!selectedZone || !canEditZonesInPhase(phaseRef.current.phase) || busy) {
      return
    }
    const result = validateZoneDraft(selectedZone.id, fields)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    const config = result.config
    setFields(zoneToDraftFields(config))
    setErrors({})
    if (sameZoneConfig(config, selectedZone)) return
    if (zoneEditRequiresConfirmation(phaseRef.current.phase)) {
      stagePendingAction(
        { kind: 'update', zone: config },
        phaseRef.current.epoch,
      )
      return
    }
    void onUpdateZone(config, currentModelTimeMs)
  }

  const handleDelete = (): void => {
    if (
      !selectedZone ||
      !canEditZonesInPhase(phaseRef.current.phase) ||
      busy
    ) {
      return
    }
    if (zoneEditRequiresConfirmation(phaseRef.current.phase)) {
      stagePendingAction(
        { kind: 'delete', zone: selectedZone },
        phaseRef.current.epoch,
      )
      return
    }
    void onDeleteZone(selectedZone.id, currentModelTimeMs)
  }

  const confirmPending = (): void => {
    const expectedId = boundPendingId
    if (expectedId === null || busy) return
    const entry = pendingRef.current
    if (!entry || entry.id !== expectedId) return
    if (entry.phaseEpoch !== phaseRef.current.epoch) return
    const currentPhase = phaseRef.current.phase
    if (
      !canEditZonesInPhase(currentPhase) ||
      !zoneEditRequiresConfirmation(currentPhase)
    ) {
      return
    }
    if (!clearPendingAction(expectedId)) return
    if (entry.action.kind === 'delete') {
      void onDeleteZone(entry.action.zone.id, currentModelTimeMs)
      return
    }
    if (entry.action.kind === 'create') {
      void onCreateZone?.(entry.action.zone, currentModelTimeMs)
      return
    }
    void onUpdateZone(entry.action.zone, currentModelTimeMs)
  }

  const cancelPending = (): void => {
    const expectedId = boundPendingId
    if (expectedId === null) return
    const entry = pendingRef.current
    if (!entry || entry.id !== expectedId) return
    if (entry.phaseEpoch !== phaseRef.current.epoch) return
    clearPendingAction(expectedId)
  }

  const handleExport = (): void => {
    if (phaseRef.current.phase !== 'paused' || busy) return
    void onExport?.()
  }

  const metrics = summary ? formatZoneMetricsSummary(summary) : []

  return (
    <aside
      aria-label="Управление зонами аналитики"
      data-testid="zones-panel"
      data-phase={phase}
      className={cn(
        'flex max-h-[52vh] w-full shrink-0 flex-col overflow-y-auto border-b bg-card p-3 text-xs text-card-foreground md:h-full md:max-h-none md:w-[23rem] md:min-w-[23rem] md:border-r md:border-b-0',
        className,
      )}
    >
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-lg leading-tight font-semibold tracking-tight">
            Зоны аналитики
          </h1>
          <p className="truncate text-[11px] text-muted-foreground">
            Прямоугольные зоны и окна наблюдения
          </p>
        </div>
        <Badge
          variant={phase === 'paused' ? 'default' : 'outline'}
          data-testid="zones-phase-badge"
        >
          {PHASE_LABELS[phase]}
        </Badge>
      </div>

      {!editable && (
        <p
          data-testid="zones-readonly-notice"
          className="mb-3 rounded-md border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground"
        >
          Во время движения зоны только отображаются. Редактирование доступно
          до старта и на паузе.
        </p>
      )}
      {phase === 'paused' && (
        <p
          data-testid="zones-reset-notice"
          className="mb-3 rounded-md border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground"
        >
          Изменение или удаление зоны на паузе после подтверждения затронет
          только её метрики; наблюдение изменённой зоны начнётся с текущего
          модельного времени.
        </p>
      )}

      <div className="space-y-3">
        <PanelSection title="Инструмент">
          <div
            role="group"
            aria-label="Инструмент зон"
            className="grid grid-cols-2 gap-1.5"
          >
            <Button
              type="button"
              size="xs"
              variant={mode === 'select' ? 'default' : 'outline'}
              data-testid="zones-mode-select"
              aria-pressed={mode === 'select'}
              disabled={!editable || busy}
              onClick={() => onModeChange('select')}
            >
              Выбор и правка
            </Button>
            <Button
              type="button"
              size="xs"
              variant={mode === 'create' ? 'default' : 'outline'}
              data-testid="zones-mode-create"
              aria-pressed={mode === 'create'}
              disabled={!editable || busy}
              onClick={() => onModeChange('create')}
            >
              Новая зона
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground">
            {mode === 'create'
              ? 'Перетащите указатель по общему холсту в любом направлении, чтобы задать прямоугольник.'
              : 'Выберите зону на холсте или в списке; маркеры на границе меняют размер.'}
          </p>
        </PanelSection>

        <PanelSection title="Зоны">
          {zones.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              Зон пока нет. Выберите «Новая зона» и нарисуйте прямоугольник на
              холсте.
            </p>
          ) : (
            <ul className="space-y-1" data-testid="zones-list">
              {zones.map((zone) => {
                const selected = zone.id === selectedZoneId
                return (
                  <li key={zone.id}>
                    <button
                      type="button"
                      data-testid={`zone-list-item-${zone.id}`}
                      data-zone-id={zone.id}
                      aria-pressed={selected}
                      onClick={() => onSelectZone(zone.id)}
                      className={cn(
                        'w-full rounded-md border px-2 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        selected
                          ? 'border-primary bg-primary/5 text-foreground'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                      )}
                    >
                      <span className="block truncate font-medium text-foreground">
                        {zone.name || zone.id}
                      </span>
                      <span className="block truncate font-mono text-[10px] text-muted-foreground">
                        {zone.id} · {zone.rect.width.toFixed(2)}×
                        {zone.rect.height.toFixed(2)} м
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </PanelSection>

        {selectedZone && (
          <>
            <Separator />
            <PanelSection title="Параметры зоны">
              <form className="space-y-2" onSubmit={handleSave} noValidate>
                <Field
                  label="Имя зоны"
                  error={errors.name}
                  testId="zone-name-input"
                >
                  <input
                    aria-label="Имя зоны"
                    data-testid="zone-name-input"
                    className={inputClass}
                    type="text"
                    autoComplete="off"
                    value={fields.name}
                    disabled={!editable || busy}
                    aria-invalid={Boolean(errors.name)}
                    onChange={(event) => setField('name', event.target.value)}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-1.5">
                  <Field label="X, м" error={errors.x} testId="zone-x-input">
                    <input
                      aria-label="X, м"
                      data-testid="zone-x-input"
                      className={inputClass}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={fields.x}
                      disabled={!editable || busy}
                      aria-invalid={Boolean(errors.x)}
                      onChange={(event) => setField('x', event.target.value)}
                    />
                  </Field>
                  <Field label="Y, м" error={errors.y} testId="zone-y-input">
                    <input
                      aria-label="Y, м"
                      data-testid="zone-y-input"
                      className={inputClass}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={fields.y}
                      disabled={!editable || busy}
                      aria-invalid={Boolean(errors.y)}
                      onChange={(event) => setField('y', event.target.value)}
                    />
                  </Field>
                  <Field
                    label="Ширина, м"
                    error={errors.width}
                    testId="zone-width-input"
                  >
                    <input
                      aria-label="Ширина, м"
                      data-testid="zone-width-input"
                      className={inputClass}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={fields.width}
                      disabled={!editable || busy}
                      aria-invalid={Boolean(errors.width)}
                      onChange={(event) =>
                        setField('width', event.target.value)
                      }
                    />
                  </Field>
                  <Field
                    label="Высота, м"
                    error={errors.height}
                    testId="zone-height-input"
                  >
                    <input
                      aria-label="Высота, м"
                      data-testid="zone-height-input"
                      className={inputClass}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={fields.height}
                      disabled={!editable || busy}
                      aria-invalid={Boolean(errors.height)}
                      onChange={(event) =>
                        setField('height', event.target.value)
                      }
                    />
                  </Field>
                </div>
                <div className="grid gap-1.5">
                  <Field
                    label="Начало окна наблюдения"
                    error={errors.windowFrom}
                    testId="zone-window-from-input"
                  >
                    <input
                      aria-label="Начало окна наблюдения"
                      data-testid="zone-window-from-input"
                      className={inputClass}
                      type="text"
                      placeholder="ГГГГ-ММ-ДДTЧЧ:ММ"
                      autoComplete="off"
                      spellCheck={false}
                      value={fields.windowFrom}
                      disabled={!editable || busy}
                      aria-invalid={Boolean(errors.windowFrom)}
                      onChange={(event) =>
                        setField('windowFrom', event.target.value)
                      }
                    />
                  </Field>
                  <Field
                    label="Конец окна наблюдения"
                    error={errors.windowTo}
                    testId="zone-window-to-input"
                  >
                    <input
                      aria-label="Конец окна наблюдения"
                      data-testid="zone-window-to-input"
                      className={inputClass}
                      type="text"
                      placeholder="ГГГГ-ММ-ДДTЧЧ:ММ"
                      autoComplete="off"
                      spellCheck={false}
                      value={fields.windowTo}
                      disabled={!editable || busy}
                      aria-invalid={Boolean(errors.windowTo)}
                      onChange={(event) =>
                        setField('windowTo', event.target.value)
                      }
                    />
                  </Field>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <Button
                    type="submit"
                    size="xs"
                    data-testid="zone-save-button"
                    disabled={!editable || busy}
                  >
                    Сохранить изменения
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    data-testid="zone-delete-button"
                    disabled={!editable || busy}
                    onClick={handleDelete}
                  >
                    Удалить зону
                  </Button>
                </div>
              </form>
            </PanelSection>
          </>
        )}

        {phase === 'paused' && (
          <>
            <Separator />
            <PanelSection title="Показатели зоны">
              {!selectedZone ? (
                <p className="text-[11px] text-muted-foreground">
                  Выберите зону, чтобы увидеть её показатели.
                </p>
              ) : !summary ? (
                <p className="text-[11px] text-muted-foreground">
                  Показатели появятся после первого шага наблюдения зоны.
                </p>
              ) : (
                <dl
                  data-testid="zone-metrics"
                  data-zone-id={selectedZone.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 rounded-md border bg-muted/30 p-2"
                >
                  {metrics.map((item) => (
                    <div key={item.label} className="contents">
                      <dt className="text-muted-foreground">{item.label}</dt>
                      <dd className="text-right font-medium tabular-nums">
                        {item.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </PanelSection>
            <Separator />
            <PanelSection title="Экспорт">
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="zones-export-button"
                disabled={busy || !onExport}
                onClick={handleExport}
              >
                Экспортировать аналитику JSON
              </Button>
              <p className="text-[10px] text-muted-foreground">
                Экспорт содержит настройки зон и агрегированные показатели без
                временных рядов.
              </p>
            </PanelSection>
          </>
        )}
      </div>

      <ZoneConfirmDialog
        pending={activePendingAction}
        busy={busy}
        onConfirm={confirmPending}
        onCancel={cancelPending}
      />
    </aside>
  )
}
