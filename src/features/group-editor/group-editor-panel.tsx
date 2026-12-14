import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import { filterGroups } from './group-operations'
import type { GroupDocumentsController } from './use-group-documents'

const inputClass =
  'h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50'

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

export function GroupEditorPanel({
  documents,
}: {
  documents: GroupDocumentsController
}) {
  const [createName, setCreateName] = useState('Новая группа')
  const [groupQuery, setGroupQuery] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const group = documents.draft
  const filteredGroups = filterGroups(documents.storedGroups, groupQuery)

  const handleCreate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    documents.createGroup({ name: createName })
  }

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) void documents.importGroupFile(file)
  }

  return (
    <aside
      aria-label="Инструменты групп"
      className="flex max-h-[46vh] w-full shrink-0 flex-col overflow-y-auto border-b bg-card p-3 text-xs md:h-full md:max-h-none md:w-[21rem] md:min-w-[21rem] md:border-r md:border-b-0"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-lg leading-tight font-semibold tracking-tight">Группы</h1>
          <p className="truncate text-[11px] text-muted-foreground">
            {group ? `${group.name} · ${group.id}` : 'Группа не открыта'}
          </p>
        </div>
        <div data-testid="group-status">
          {!group ? (
            <Badge variant="outline">Нет группы</Badge>
          ) : documents.hasUnsavedChanges ? (
            <Badge variant="destructive">Не сохранено</Badge>
          ) : (
            <Badge variant="secondary">Сохранено</Badge>
          )}
        </div>
      </div>

      <div className="space-y-3">
        <PanelSection title="Документ группы">
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              onClick={() => void documents.saveCurrentGroup()}
              disabled={!group || documents.busy}
              title="Сохранить группу в IndexedDB"
            >
              Сохранить
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => documents.downloadCurrentGroup()}
              disabled={!group || documents.busy}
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
              aria-label="Файл JSON группы"
              className="sr-only"
              onChange={handleFileChange}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void documents.refreshGroups()}
              disabled={documents.loadingGroups || documents.busy}
            >
              Обновить список
            </Button>
          </div>
          {group && (
            <div className="grid grid-cols-2 gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => documents.revertCurrentGroup()}
                disabled={!documents.draftDirty || documents.busy}
                title="Вернуть последнее сохранённое состояние"
              >
                Отменить правки
              </Button>
              <Button
                type="button"
                size="xs"
                variant="destructive"
                onClick={() => documents.deleteCurrentGroup()}
                disabled={documents.busy}
              >
                Удалить группу
              </Button>
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            Сохранение выполняется только по команде в IndexedDB. Карта не требуется.
          </p>
        </PanelSection>

        <PanelSection title="Поиск групп">
          <label className="grid gap-1 text-[11px] text-muted-foreground">
            <span>Название или ID</span>
            <input
              aria-label="Поиск групп"
              className={inputClass}
              placeholder="Найти группу"
              value={groupQuery}
              onChange={(event) => setGroupQuery(event.target.value)}
            />
          </label>
          <div
            className="max-h-52 space-y-1 overflow-y-auto rounded-md border p-1"
            data-testid="groups-list"
          >
            {documents.loadingGroups && documents.storedGroups.length === 0 ? (
              <p className="p-2 text-[11px] text-muted-foreground">Загрузка групп…</p>
            ) : filteredGroups.length === 0 ? (
              <p className="p-2 text-[11px] text-muted-foreground">
                {documents.storedGroups.length === 0
                  ? 'Нет сохранённых групп'
                  : 'Группы не найдены'}
              </p>
            ) : (
              filteredGroups.map((stored) => {
                const isCurrent = group?.id === stored.id
                return (
                  <div
                    key={stored.id}
                    className={cn(
                      'flex items-center gap-1 rounded px-1 py-1',
                      isCurrent ? 'bg-secondary' : 'hover:bg-muted/60',
                    )}
                  >
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      aria-label={`Открыть группу ${stored.name}`}
                      onClick={() => documents.openStoredGroup(stored)}
                      disabled={documents.busy}
                    >
                      <span className="block truncate text-xs font-medium">
                        {stored.name}
                      </span>
                      <span className="block truncate font-mono text-[10px] text-muted-foreground">
                        {stored.id} · {stored.members.length} уч.
                      </span>
                    </button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Удалить группу ${stored.name}`}
                      title="Удалить сохранённую группу"
                      onClick={() => documents.requestDeleteStoredGroup(stored)}
                      disabled={documents.busy}
                    >
                      ×
                    </Button>
                  </div>
                )
              })
            )}
          </div>
        </PanelSection>

        <PanelSection title="Новая группа">
          <form className="space-y-2 rounded-md border border-dashed p-2" onSubmit={handleCreate}>
            <label className="grid gap-1 text-[11px] text-muted-foreground">
              <span>Название</span>
              <input
                aria-label="Название новой группы"
                className={inputClass}
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
              />
            </label>
            <Button type="submit" size="xs" variant="secondary" disabled={documents.busy}>
              Создать группу
            </Button>
          </form>
        </PanelSection>

        <PanelSection title="Диагностика">
          {documents.storageDiagnostics.length > 0 && (
            <ul className="max-h-28 space-y-1 overflow-y-auto text-[11px] text-destructive">
              {documents.storageDiagnostics.map((diagnostic, index) => (
                <li key={`${diagnostic.table}-${diagnostic.recordId ?? index}`}>
                  {diagnostic.message}
                </li>
              ))}
            </ul>
          )}
          {documents.storageDiagnostics.length === 0 && (
            <p className="text-[11px] text-muted-foreground">Повреждённых записей не найдено.</p>
          )}
        </PanelSection>

        {documents.notice && (
          <div
            role={documents.notice.tone === 'error' ? 'alert' : 'status'}
            data-testid="group-notice"
            className={cn(
              'rounded-md border p-2 text-[11px]',
              documents.notice.tone === 'error' &&
                'border-destructive/40 bg-destructive/10 text-destructive',
              documents.notice.tone === 'warning' &&
                'border-[var(--canvas-point)]/40 bg-[var(--canvas-point)]/10 text-foreground',
              (documents.notice.tone === 'success' || documents.notice.tone === 'info') &&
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
                    <li key={`${diagnostic.code}-${index}`}>{diagnostic.message}</li>
                  ))}
                </ul>
              )}
          </div>
        )}
      </div>

      <Separator className="my-3" />
      <p className="text-[10px] leading-relaxed text-muted-foreground">
        Группы независимы от карт. У агента неизменяемый ID, русское ФИО, радиус,
        максимальная скорость и ускорение; агент принадлежит ровно одной группе.
      </p>
    </aside>
  )
}
