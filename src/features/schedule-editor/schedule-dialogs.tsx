import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { ScheduleDocumentsController } from './use-schedule-documents'

function replacementDescription(
  action: NonNullable<ScheduleDocumentsController['pendingReplacement']>,
): string {
  if (action.kind === 'create') {
    return `Создать расписание «${action.schedule.name}»? Текущее расписание содержит несохранённые изменения.`
  }
  if (action.kind === 'open') {
    return `Открыть расписание «${action.schedule.name}»? Текущее расписание содержит несохранённые изменения.`
  }
  const schedule = action.document.data
  return `Импортировать расписание «${schedule.name}» из файла ${action.fileName}? Текущее расписание содержит несохранённые изменения.`
}

function conflictReasonText(reason: 'exists' | 'changed' | 'deleted'): string {
  switch (reason) {
    case 'exists':
      return 'В локальном хранилище уже есть расписание с таким ID. Для замены нужно подтвердить замену.'
    case 'changed':
      return 'Сохранённое расписание изменилось после показа конфликта. Будет запрошено подтверждение актуального снимка.'
    case 'deleted':
      return 'Сохранённое расписание было удалено после показа конфликта. Подтвердите создание записи из импортируемого файла.'
  }
}

export function ScheduleModal({
  titleId,
  testId,
  children,
}: {
  titleId: string
  testId: string
  children: ReactNode
}) {
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    dialog.focus()

    const getFocusable = (): HTMLElement[] =>
      Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getAttribute('aria-hidden') !== 'true')

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // Фоновый ввод и обработчики под модальным окном не должны срабатывать.
        event.stopPropagation()
        return
      }
      if (event.key !== 'Tab') return
      const focusable = getFocusable()
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = focusable[0]!
      const last = focusable[focusable.length - 1]!
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || active === dialog || !dialog.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || active === dialog || !dialog.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus()
      }
    }
  }, [])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/30 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={testId}
        tabIndex={-1}
        className="w-full max-w-md space-y-3 rounded-lg border bg-card p-4 text-card-foreground shadow-lg outline-none"
      >
        {children}
      </div>
    </div>
  )
}

export function ScheduleDialogs({
  documents,
}: {
  documents: ScheduleDocumentsController
}) {
  const pendingMapChange = documents.pendingMapChange
  const pendingReplacement = documents.pendingReplacement
  const pendingImport = documents.pendingImport

  if (pendingMapChange) {
    const dialogTitleId = 'schedule-map-change-dialog-title'
    return (
      <ScheduleModal
        key="map-change"
        titleId={dialogTitleId}
        testId="map-change-dialog"
      >
        <h2 id={dialogTitleId} className="text-base font-semibold">
          Смена карты расписания
        </h2>
        <p className="text-sm text-muted-foreground">
          Перейти на карту «{pendingMapChange.mapName}» ({pendingMapChange.mapId})?
          Выберите перезапись текущего расписания или создание копии с новым ID.
        </p>
        <p className="text-xs text-muted-foreground">
          В целевом расписании все ссылки на стартовые и конечные точки будут
          очищены — их нужно выбрать заново. Копия не изменяет оригинал. В
          IndexedDB ничего не записывается до явного сохранения.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={documents.cancelMapChange}
          >
            Отмена
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-testid="map-change-copy"
            onClick={() => documents.resolveMapChange('copy')}
          >
            Создать копию
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            data-testid="map-change-overwrite"
            onClick={() => documents.resolveMapChange('overwrite')}
          >
            Перезаписать расписание
          </Button>
        </div>
      </ScheduleModal>
    )
  }

  if (pendingReplacement) {
    const dialogTitleId = 'schedule-unsaved-dialog-title'
    return (
      <ScheduleModal
        key="unsaved"
        titleId={dialogTitleId}
        testId="unsaved-dialog"
      >
        <h2 id={dialogTitleId} className="text-base font-semibold">
          Несохранённые изменения
        </h2>
        <p className="text-sm text-muted-foreground">
          {replacementDescription(pendingReplacement)}
        </p>
        <p className="text-xs text-muted-foreground">
          Сохраните текущее расписание кнопкой «Сохранить» или продолжите без
          сохранения — несохранённые правки будут потеряны.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={documents.cancelPendingReplacement}
          >
            Отмена
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={documents.confirmPendingReplacement}
          >
            Продолжить без сохранения
          </Button>
        </div>
      </ScheduleModal>
    )
  }

  if (!pendingImport) return null

  const dialogTitleId = 'schedule-conflict-dialog-title'
  const incomingName =
    pendingImport.document.kind === 'schedule'
      ? pendingImport.document.data.name
      : pendingImport.id
  const existing = pendingImport.existing

  return (
    <ScheduleModal
      key="import-conflict"
      titleId={dialogTitleId}
      testId="import-conflict-dialog"
    >
      <h2 id={dialogTitleId} className="text-base font-semibold">
        Конфликт ID при импорте
      </h2>
      <p className="text-sm text-muted-foreground">
        {conflictReasonText(pendingImport.reason)}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-2 text-xs">
        <dt className="text-muted-foreground">Импортируемое расписание</dt>
        <dd className="truncate">
          {incomingName} · {pendingImport.id}
        </dd>
        <dt className="text-muted-foreground">В хранилище</dt>
        <dd className="truncate">
          {existing ? `${existing.name} · ${existing.id}` : 'запись отсутствует'}
        </dd>
      </dl>
      <p className="text-xs text-muted-foreground">
        Замена выполняется с подтверждением актуального снимка записи. При
        изменении записи в другом месте конфликт появится снова с новыми
        данными.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={documents.busy}
          onClick={() => void documents.resolveImportConflict('cancel')}
        >
          Отмена
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={documents.busy}
          onClick={() => void documents.resolveImportConflict('replace')}
        >
          {pendingImport.reason === 'deleted' ? 'Импортировать' : 'Заменить'}
        </Button>
      </div>
    </ScheduleModal>
  )
}
