import { Button } from '@/components/ui/button'
import { GroupModal } from './group-modal'
import type { GroupDocumentsController } from './use-group-documents'

function replacementDescription(
  action: NonNullable<GroupDocumentsController['pendingReplacement']>,
): string {
  if (action.kind === 'create') {
    return `Создать группу «${action.group.name}»? Текущая группа содержит несохранённые изменения.`
  }
  if (action.kind === 'open') {
    return `Открыть группу «${action.group.name}»? Текущая группа содержит несохранённые изменения.`
  }
  const group = action.document.data
  return `Импортировать группу «${group.name}» из файла ${action.fileName}? Текущая группа содержит несохранённые изменения.`
}

function conflictReasonText(reason: 'exists' | 'changed' | 'deleted'): string {
  switch (reason) {
    case 'exists':
      return 'В локальном хранилище уже есть группа с таким ID. Для замены нужно подтвердить замену.'
    case 'changed':
      return 'Сохранённая группа изменилась после показа конфликта. Будет запрошено подтверждение актуального снимка.'
    case 'deleted':
      return 'Сохранённая группа была удалена после показа конфликта. Подтвердите создание записи из импортируемого файла.'
  }
}

export function GroupDialogs({
  documents,
}: {
  documents: GroupDocumentsController
}) {
  const pendingReplacement = documents.pendingReplacement
  const pendingDeletion = documents.pendingDeletion
  const pendingImport = documents.pendingImport

  if (pendingReplacement) {
    return (
      <GroupModal
        open
        onClose={documents.cancelPendingReplacement}
        testId="unsaved-dialog"
        title="Несохранённые изменения"
        description={replacementDescription(pendingReplacement)}
      >
        <p className="text-xs text-muted-foreground">
          Нажмите «Отмена», чтобы вернуться и сохранить текущую группу кнопкой «Сохранить»,
          или продолжите без сохранения — несохранённые правки будут потеряны.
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
      </GroupModal>
    )
  }

  if (pendingDeletion) {
    return (
      <GroupModal
        open
        onClose={documents.cancelPendingDeletion}
        testId="delete-dialog"
        title="Удалить группу?"
        description={
          <>
            Группа «{pendingDeletion.name}» ({pendingDeletion.id})
            {pendingDeletion.stored
              ? ' будет удалена из IndexedDB. Зависимые расписания не удаляются и сохранят ссылку на отсутствующую группу.'
              : ' ещё не сохранена и будет удалена из черновика.'}
          </>
        }
      >
        {pendingDeletion.unsavedChanges && (
          <p className="text-xs text-destructive">
            Несохранённые правки текущей группы будут потеряны.
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={documents.cancelPendingDeletion}
          >
            Отмена
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={documents.busy}
            onClick={() => void documents.confirmPendingDeletion()}
          >
            Удалить
          </Button>
        </div>
      </GroupModal>
    )
  }

  if (!pendingImport) return null

  const incomingName =
    pendingImport.document.kind === 'group'
      ? pendingImport.document.data.name
      : pendingImport.id
  const existing = pendingImport.existing

  return (
    <GroupModal
      open
      onClose={() => void documents.resolveImportConflict('cancel')}
      testId="import-conflict-dialog"
      title="Конфликт ID при импорте"
      description={conflictReasonText(pendingImport.reason)}
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-2 text-xs">
        <dt className="text-muted-foreground">Импортируемая группа</dt>
        <dd className="truncate">
          {incomingName} · {pendingImport.id}
        </dd>
        <dt className="text-muted-foreground">В хранилище</dt>
        <dd className="truncate">
          {existing ? `${existing.name} · ${existing.id}` : 'запись отсутствует'}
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
    </GroupModal>
  )
}
