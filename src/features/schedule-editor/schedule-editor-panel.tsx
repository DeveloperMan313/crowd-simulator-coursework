import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import { selectActiveMembers } from '@/models/group'
import { useEditorStore } from '@/state/editorStore'
import {
  addBindingForGroup,
  filterGroupsByName,
  relinkGroup,
  removeBinding,
  setBindingCount,
  setBindingStartPoint,
} from './schedule-operations'
import type { ScheduleDocumentsController } from './use-schedule-documents'

const inputClass =
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'

function PanelSection({ title, children }: { title: string; children: ReactNode }) {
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
  className,
}: {
  label: string
  children: ReactNode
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
    </label>
  )
}

export function ScheduleEditorPanel({
  documents,
}: {
  documents: ScheduleDocumentsController
}) {
  const [createName, setCreateName] = useState('Новое расписание')
  const [createMapId, setCreateMapId] = useState('')
  const [selectedStoredId, setSelectedStoredId] = useState('')
  const [groupQuery, setGroupQuery] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const draft = documents.draft
  const storedMaps = documents.storedMaps
  const storedGroups = documents.storedGroups
  const storedSchedules = documents.storedSchedules

  const effectiveCreateMapId = storedMaps.some((map) => map.id === createMapId)
    ? createMapId
    : (storedMaps[0]?.id ?? '')
  const effectiveStoredId = storedSchedules.some(
    (schedule) => schedule.id === selectedStoredId,
  )
    ? selectedStoredId
    : (storedSchedules[0]?.id ?? '')

  const draftMap = draft
    ? storedMaps.find((map) => map.id === draft.mapId) ?? null
    : null
  const filteredGroups = filterGroupsByName(storedGroups, groupQuery)
  const boundGroupIds = new Set(
    draft?.groupBindings.map((binding) => binding.groupId) ?? [],
  )

  const updateDraft = (
    updater: Parameters<
      ReturnType<typeof useEditorStore.getState>['updateScheduleDraft']
    >[0],
  ): void => {
    if (!useEditorStore.getState().schedules.draft) return
    useEditorStore.getState().updateScheduleDraft(updater)
  }

  const handleCreate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    documents.createSchedule({ name: createName, mapId: effectiveCreateMapId })
  }

  const handleFileChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void documents.importScheduleFile(file)
  }

  const handleOpenStored = (): void => {
    const target = storedSchedules.find(
      (schedule) => schedule.id === effectiveStoredId,
    )
    if (target) documents.openStoredSchedule(target)
  }

  const handleBindGroup = (groupId: string, memberCount: number): void => {
    updateDraft((schedule) =>
      addBindingForGroup(schedule, groupId, Math.max(1, memberCount)),
    )
  }

  return (
    <aside
      aria-label="Инструменты расписаний"
      className="flex max-h-[50vh] w-full shrink-0 flex-col overflow-y-auto border-b bg-card p-3 text-xs md:h-full md:max-h-none md:w-[23rem] md:min-w-[23rem] md:border-r md:border-b-0"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-lg leading-tight font-semibold tracking-tight">
            Расписания
          </h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {draft ? `${draft.name} · ${draft.id}` : 'Расписание не открыто'}
          </p>
        </div>
        <div data-testid="schedule-status">
          {!draft ? (
            <Badge variant="outline">Нет расписания</Badge>
          ) : documents.hasUnsavedChanges ? (
            <Badge variant="destructive">Не сохранено</Badge>
          ) : (
            <Badge variant="secondary">Сохранено</Badge>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <PanelSection title="Документ расписания">
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              onClick={() => void documents.saveCurrentSchedule()}
              disabled={!draft || documents.busy}
              title="Сохранить расписание в IndexedDB"
            >
              Сохранить
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => documents.downloadCurrentSchedule()}
              disabled={!draft || documents.busy}
            >
              Скачать JSON
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={documents.busy}
            >
              Импорт JSON
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Файл JSON расписания"
              className="sr-only"
              onChange={handleFileChange}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void documents.refreshData()}
              disabled={documents.loading || documents.busy}
            >
              Обновить список
            </Button>
            {draft && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => documents.revertCurrentSchedule()}
                disabled={!documents.draftDirty || documents.busy}
                title="Вернуть последнее сохранённое состояние"
              >
                Отменить правки
              </Button>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Сохранение выполняется только по команде в IndexedDB; несохранённые
            правки не записываются автоматически.
          </p>
        </PanelSection>

        <PanelSection title="Открыть расписание">
          <div className="flex items-end gap-1.5">
            <Field label="Сохранённые расписания" className="min-w-0 flex-1">
              <select
                aria-label="Сохранённые расписания"
                className={inputClass}
                value={effectiveStoredId}
                onChange={(event) => setSelectedStoredId(event.target.value)}
                disabled={storedSchedules.length === 0 || documents.loading}
              >
                {storedSchedules.length === 0 ? (
                  <option value="">Нет сохранённых расписаний</option>
                ) : (
                  storedSchedules.map((schedule) => (
                    <option key={schedule.id} value={schedule.id}>
                      {schedule.name} · {schedule.id}
                    </option>
                  ))
                )}
              </select>
            </Field>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={handleOpenStored}
              disabled={!effectiveStoredId || documents.busy}
            >
              Открыть
            </Button>
          </div>
        </PanelSection>

        <PanelSection title="Новое расписание">
          <form
            className="space-y-2 rounded-md border border-dashed p-2"
            onSubmit={handleCreate}
          >
            <Field label="Название">
              <input
                aria-label="Название нового расписания"
                className={inputClass}
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
              />
            </Field>
            <Field label="Карта">
              <select
                aria-label="Карта нового расписания"
                className={inputClass}
                value={effectiveCreateMapId}
                onChange={(event) => setCreateMapId(event.target.value)}
                disabled={storedMaps.length === 0}
              >
                {storedMaps.length === 0 ? (
                  <option value="">Нет сохранённых карт</option>
                ) : (
                  storedMaps.map((map) => (
                    <option key={map.id} value={map.id}>
                      {map.name} · {map.id}
                    </option>
                  ))
                )}
              </select>
            </Field>
            <p className="text-[10px] text-muted-foreground">
              Начало и конец периода подставляются автоматически (сутки от
              текущего момента), затем их можно изменить вручную справа.
            </p>
            <Button
              type="submit"
              size="xs"
              variant="secondary"
              disabled={documents.busy || storedMaps.length === 0}
            >
              Создать расписание
            </Button>
          </form>
        </PanelSection>

        {draft && (
          <PanelSection title="Карта расписания">
            <Field label="Текущая карта">
              <select
                aria-label="Карта расписания"
                className={inputClass}
                value={draft.mapId}
                onChange={(event) => documents.requestMapChange(event.target.value)}
                disabled={documents.busy}
              >
                {!storedMaps.some((map) => map.id === draft.mapId) && (
                  <option value={draft.mapId}>
                    Недоступная карта: {draft.mapId}
                  </option>
                )}
                {storedMaps.map((map) => (
                  <option key={map.id} value={map.id}>
                    {map.name} · {map.id}
                  </option>
                ))}
              </select>
            </Field>
            <p className="text-[11px] text-muted-foreground">
              {draftMap
                ? `Точек на карте: ${draftMap.points.length}.`
                : 'Карта не найдена в локальном хранилище.'}{' '}
              Смена карты запросит перезапись или копию с новым ID; ссылки на
              точки будут очищены, запись в базу не выполняется до явного
              сохранения.
            </p>
          </PanelSection>
        )}

        <PanelSection title="Группы">
          <Field label="Поиск по имени">
            <input
              aria-label="Поиск групп"
              className={inputClass}
              placeholder="Найти группу"
              value={groupQuery}
              onChange={(event) => setGroupQuery(event.target.value)}
            />
          </Field>
          <p className="text-[10px] text-muted-foreground">
            Связь с расписанием — по ID группы, а не по имени. Переименование
            группы не разрывает привязку.
          </p>
          <div
            className="max-h-52 space-y-1 overflow-y-auto rounded-md border p-1"
            data-testid="schedule-groups-list"
          >
            {documents.loading && storedGroups.length === 0 ? (
              <p className="p-2 text-[11px] text-muted-foreground">
                Загрузка групп…
              </p>
            ) : filteredGroups.length === 0 ? (
              <p className="p-2 text-[11px] text-muted-foreground">
                {storedGroups.length === 0
                  ? 'Нет сохранённых групп. Создайте или импортируйте их на /groups.'
                  : 'Группы не найдены'}
              </p>
            ) : (
              filteredGroups.map((group) => {
                const isBound = boundGroupIds.has(group.id)
                return (
                  <div
                    key={group.id}
                    data-testid="schedule-group-item"
                    data-group-id={group.id}
                    className={cn(
                      'flex items-center gap-1 rounded px-1 py-1',
                      isBound ? 'bg-secondary' : 'hover:bg-muted/60',
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">
                        {group.name}
                      </span>
                      <span className="block truncate font-mono text-[10px] text-muted-foreground">
                        {group.id} · {group.members.length} уч.
                      </span>
                    </div>
                    {draft &&
                      (isBound ? (
                        <Badge variant="secondary">Привязана</Badge>
                      ) : (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          aria-label={`Привязать группу ${group.name} (${group.id})`}
                          onClick={() =>
                            handleBindGroup(group.id, group.members.length)
                          }
                          disabled={documents.busy}
                        >
                          Привязать
                        </Button>
                      ))}
                  </div>
                )
              })
            )}
          </div>
        </PanelSection>

        {draft && (
          <PanelSection title="Привязки групп">
            {draft.groupBindings.length === 0 ? (
              <p className="rounded-md border border-dashed p-2 text-[11px] text-muted-foreground">
                Группы не привязаны. Привяжите группу из списка выше.
              </p>
            ) : (
              <div className="space-y-2" data-testid="group-bindings">
                {draft.groupBindings.map((binding) => {
                  const group = storedGroups.find(
                    (item) => item.id === binding.groupId,
                  )
                  if (!group) {
                    const available = storedGroups.filter(
                      (item) => !boundGroupIds.has(item.id),
                    )
                    return (
                      <div
                        key={binding.groupId}
                        data-testid="missing-group-binding"
                        className="space-y-1.5 rounded-md border border-destructive/40 bg-destructive/10 p-2"
                      >
                        <p className="text-[11px] font-medium text-destructive">
                          Группа отсутствует: <span className="font-mono">{binding.groupId}</span>
                        </p>
                        <p className="text-[10px] text-muted-foreground">
                          Замена по имени не выполняется. Выберите существующую
                          группу по ID или удалите привязку вместе с записями.
                        </p>
                        <Field label="Привязать к существующей группе">
                          <select
                            aria-label={`Новая группа для ${binding.groupId}`}
                            className={inputClass}
                            value=""
                            onChange={(event) => {
                              const newGroupId = event.target.value
                              if (!newGroupId) return
                              updateDraft((schedule) =>
                                relinkGroup(
                                  schedule,
                                  binding.groupId,
                                  newGroupId,
                                ),
                              )
                            }}
                            disabled={available.length === 0 || documents.busy}
                          >
                            <option value="">
                              {available.length === 0
                                ? 'Нет свободных групп'
                                : 'Выберите группу'}
                            </option>
                            {available.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name} · {item.id}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive"
                          aria-label={`Удалить привязку отсутствующей группы ${binding.groupId}`}
                          onClick={() =>
                            updateDraft((schedule) =>
                              removeBinding(schedule, binding.groupId),
                            )
                          }
                          disabled={documents.busy}
                        >
                          Удалить привязку и записи
                        </Button>
                      </div>
                    )
                  }

                  const active = selectActiveMembers(group, binding.count)
                  const activePreview = active
                    .slice(0, 3)
                    .map((member) => member.fullName)
                    .join(', ')
                  const points = draftMap?.points ?? []
                  const startPointMissing =
                    binding.startPointId !== '' &&
                    !points.some((point) => point.id === binding.startPointId)
                  return (
                    <div
                      key={binding.groupId}
                      data-testid="group-binding"
                      data-group-id={group.id}
                      className="space-y-1.5 rounded-md border bg-muted/20 p-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate text-[11px] font-medium text-foreground">
                            {group.name}
                          </div>
                          <div className="truncate font-mono text-[10px] text-muted-foreground">
                            ID: {group.id}
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          aria-label={`Отвязать группу ${group.name} (${group.id})`}
                          onClick={() =>
                            updateDraft((schedule) =>
                              removeBinding(schedule, group.id),
                            )
                          }
                          disabled={documents.busy}
                        >
                          Отвязать
                        </Button>
                      </div>
                      <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-1.5">
                        <Field label="Стартовая точка">
                          <select
                            aria-label={`Стартовая точка группы ${group.name} (${group.id})`}
                            className={inputClass}
                            value={binding.startPointId}
                            onChange={(event) =>
                              updateDraft((schedule) =>
                                setBindingStartPoint(
                                  schedule,
                                  group.id,
                                  event.target.value,
                                ),
                              )
                            }
                            disabled={!draftMap || documents.busy}
                          >
                            <option value="">Не выбрана</option>
                            {startPointMissing && (
                              <option value={binding.startPointId}>
                                Отсутствует: {binding.startPointId}
                              </option>
                            )}
                            {points.map((point) => (
                              <option key={point.id} value={point.id}>
                                {point.name} · {point.id}
                              </option>
                            ))}
                          </select>
                        </Field>
                        <Field label="N">
                          <input
                            aria-label={`Число активных участников ${group.name} (${group.id})`}
                            className={inputClass}
                            type="number"
                            min="1"
                            step="1"
                            value={binding.count}
                            onChange={(event) => {
                              const parsed = Number(event.target.value)
                              if (Number.isInteger(parsed) && parsed >= 1) {
                                updateDraft((schedule) =>
                                  setBindingCount(schedule, group.id, parsed),
                                )
                              }
                            }}
                            disabled={documents.busy}
                          />
                        </Field>
                      </div>
                      <div
                        className="text-[10px] text-muted-foreground"
                        data-testid="active-members-preview"
                      >
                        Активны первые {binding.count}{' '}
                        {binding.count > group.members.length ? (
                          <span className="text-destructive">
                            (в группе только {group.members.length})
                          </span>
                        ) : (
                          `из ${group.members.length}`
                        )}
                        {activePreview ? `: ${activePreview}` : ''}
                        {active.length > 3 ? '…' : ''}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </PanelSection>
        )}

        <PanelSection title="Диагностика хранилища">
          {documents.storageDiagnostics.length > 0 ? (
            <ul className="max-h-28 space-y-1 overflow-y-auto text-[11px] text-destructive">
              {documents.storageDiagnostics.map((diagnostic, index) => (
                <li key={`${diagnostic.table}-${diagnostic.recordId ?? index}`}>
                  {diagnostic.message}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Повреждённых записей не найдено.
            </p>
          )}
        </PanelSection>

        {documents.notice && (
          <div
            role={documents.notice.tone === 'error' ? 'alert' : 'status'}
            data-testid="schedule-notice"
            className={cn(
              'rounded-md border p-2 text-[11px]',
              documents.notice.tone === 'error' &&
                'border-destructive/40 bg-destructive/10 text-destructive',
              documents.notice.tone === 'warning' &&
                'border-[var(--canvas-point)]/40 bg-[var(--canvas-point)]/10 text-foreground',
              (documents.notice.tone === 'success' ||
                documents.notice.tone === 'info') &&
                'border-border bg-muted/50 text-foreground',
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <span>{documents.notice.message}</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground"
                aria-label="Скрыть сообщение"
                onClick={documents.dismissNotice}
              >
                ×
              </button>
            </div>
            {documents.notice.issues && documents.notice.issues.length > 0 && (
              <ul className="mt-1 max-h-32 list-disc space-y-0.5 overflow-y-auto pl-4">
                {documents.notice.issues.map((issue, index) => (
                  <li key={`${issue.path}-${index}`}>
                    {issue.path ? `${issue.path}: ` : ''}
                    {issue.message}
                  </li>
                ))}
              </ul>
            )}
            {documents.notice.diagnostics &&
              documents.notice.diagnostics.length > 0 && (
                <ul className="mt-1 max-h-32 list-disc space-y-0.5 overflow-y-auto pl-4">
                  {documents.notice.diagnostics.map((diagnostic, index) => (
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
        Расписание принадлежит одной карте; ссылки на карту, точки и группы
        хранятся по ID. Интервалы полуоткрытые, время локальное, конец раньше
        начала означает переход через полночь.
      </p>
    </aside>
  )
}
