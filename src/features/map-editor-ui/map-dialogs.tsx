import { Button } from '@/components/ui/button'
import type {
  MapDocumentsController,
  PendingMapReplacement,
} from './use-map-documents'

interface MapDialogsProps {
  documents: MapDocumentsController
}

function replacementDescription(action: PendingMapReplacement): string {
  if (action.kind === 'create') {
    return `Создать карту «${action.map.name}»? Текущая карта содержит несохранённые изменения.`
  }
  if (action.kind === 'open') {
    return `Открыть карту «${action.map.name}»? Текущая карта содержит несохранённые изменения.`
  }
  const document = action.document.data
  return `Импортировать карту «${document.name}» из файла ${action.fileName}? Текущая карта содержит несохранённые изменения.`
}

function conflictReasonText(reason: 'exists' | 'changed' | 'deleted'): string {
  switch (reason) {
    case 'exists':
      return 'В локальном хранилище уже есть карта с таким ID. Для замены нужно подтвердить замену.'
    case 'changed':
      return 'Сохранённая карта изменилась после показа конфликта. Будет запрошено подтверждение актуального снимка.'
    case 'deleted':
      return 'Сохранённая карта была удалена после показа конфликта. Подтвердите создание записи из импортируемого файла.'
  }
}

export function MapDialogs({ documents }: MapDialogsProps) {
  const pendingReplacement = documents.pendingReplacement
  const pendingImport = documents.pendingImport

  if (pendingReplacement) {
    const dialogTitleId = 'map-unsaved-dialog-title'
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/30 p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={dialogTitleId}
          data-testid="unsaved-dialog"
          className="w-full max-w-md space-y-3 rounded-lg border bg-card p-4 text-card-foreground shadow-lg"
        >
          <h2 id={dialogTitleId} className="text-base font-semibold">
            Несохранённые изменения
          </h2>
          <p className="text-sm text-muted-foreground">
            {replacementDescription(pendingReplacement)}
          </p>
          <p className="text-xs text-muted-foreground">
            Сохраните текущую карту кнопкой «Сохранить» или продолжите без сохранения —
            несохранённые правки будут потеряны.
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
        </div>
      </div>
    )
  }

  if (!pendingImport) return null

  const dialogTitleId = 'map-conflict-dialog-title'
  const incomingName =
    pendingImport.document.kind === 'map'
      ? pendingImport.document.data.name
      : pendingImport.id
  const existing = pendingImport.existing

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/30 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={dialogTitleId}
        data-testid="import-conflict-dialog"
        className="w-full max-w-md space-y-3 rounded-lg border bg-card p-4 text-card-foreground shadow-lg"
      >
        <h2 id={dialogTitleId} className="text-base font-semibold">
          Конфликт ID при импорте
        </h2>
        <p className="text-sm text-muted-foreground">
          {conflictReasonText(pendingImport.reason)}
        </p>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-2 text-xs">
          <dt className="text-muted-foreground">Импортируемая карта</dt>
          <dd className="truncate">
            {incomingName} · {pendingImport.id}
          </dd>
          <dt className="text-muted-foreground">В хранилище</dt>
          <dd className="truncate">
            {existing
              ? `${existing.name} · ${existing.id}`
              : 'запись отсутствует'}
          </dd>
        </dl>
        <p className="text-xs text-muted-foreground">
          Замена выполняется с подтверждением актуального снимка записи. При изменении
          записи в другом месте конфликт появится снова с новыми данными.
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
      </div>
    </div>
  )
}
