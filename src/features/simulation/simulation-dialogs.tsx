import { Button } from '@/components/ui/button'
import { ModalDialog } from '@/features/map-editor-ui/modal-dialog'
import type { ImportConflict } from '@/storage/repository'
import {
  conflictReasonMessage,
  existingDocumentLabel,
  importDocumentLabel,
} from './simulation-documents'

interface ImportConflictDialogProps {
  readonly conflict: ImportConflict | null
  readonly busy: boolean
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

export function SimulationImportConflictDialog({
  conflict,
  busy,
  onConfirm,
  onCancel,
}: ImportConflictDialogProps) {
  if (!conflict) return null
  const existing = conflict.existing as
    | { readonly name?: string; readonly id: string }
    | null
  return (
    <ModalDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
      title="Конфликт ID при импорте"
      description={
        <span>
          {conflictReasonMessage(conflict.reason)} Замена выполняется только с
          подтверждением показанного актуального снимка записи.
        </span>
      }
      testId="import-conflict-dialog"
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-2 text-xs">
        <dt className="text-muted-foreground">Импортируемая запись</dt>
        <dd className="min-w-0 break-words">
          {importDocumentLabel(conflict.document)}
        </dd>
        <dt className="text-muted-foreground">Актуальный снимок в хранилище</dt>
        <dd className="min-w-0 break-words">
          {existingDocumentLabel(existing)}
        </dd>
      </dl>
      <p className="text-xs text-muted-foreground">
        Если запись изменится или исчезнет до подтверждения, конфликт появится
        снова с новыми данными, а импорт не будет выполнен.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={onCancel}
        >
          Отмена
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={busy}
          onClick={onConfirm}
        >
          {conflict.reason === 'deleted' ? 'Импортировать' : 'Заменить'}
        </Button>
      </div>
    </ModalDialog>
  )
}

interface ResetDialogProps {
  readonly open: boolean
  readonly busy: boolean
  readonly savingRecording: boolean
  readonly canSaveRecording: boolean
  readonly statusLabel: string
  readonly modelTimeLabel: string
  readonly saveError: string | null
  readonly savedMessage: string | null
  readonly onSave: () => void | Promise<void>
  readonly onConfirm: () => void | Promise<void>
  readonly onCancel: () => void
}

export function SimulationResetDialog({
  open,
  busy,
  savingRecording,
  canSaveRecording,
  statusLabel,
  modelTimeLabel,
  saveError,
  savedMessage,
  onSave,
  onConfirm,
  onCancel,
}: ResetDialogProps) {
  const controlsDisabled = busy || savingRecording
  return (
    <ModalDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel()
      }}
      title="Сброс эксперимента"
      description={
        <span>
          Текущее состояние: {statusLabel}, модельное время {modelTimeLabel}.
          После сброса расчёт остановится, а карту, расписание, период и
          параметры можно будет выбрать заново.
        </span>
      }
      testId="reset-confirm-dialog"
    >
      <p className="text-xs text-muted-foreground">
        Перед сбросом можно скачать реальную запись эксперимента .crowdrec с
        постоянной записью и текущими снимками. Скачивание доступно на паузе или
        после завершения. Отмена сохраняет эксперимент без изменений; сбой
        экспорта не выполняет сброс.
      </p>
      {!canSaveRecording && (
        <p className="text-xs text-muted-foreground">
          Чтобы сохранить запись перед сбросом, поставьте расчёт на паузу или
          дождитесь завершения периода.
        </p>
      )}
      {savedMessage && (
        <p
          role="status"
          data-testid="reset-save-status"
          className="rounded-md border border-border bg-muted/50 p-2 text-xs text-foreground"
        >
          {savedMessage}
        </p>
      )}
      {saveError && (
        <p
          role="alert"
          data-testid="reset-save-error"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive"
        >
          {saveError}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={controlsDisabled}
          onClick={onCancel}
        >
          Отмена
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={controlsDisabled || !canSaveRecording}
          title={
            canSaveRecording
              ? 'Скачать запись .crowdrec'
              : 'Доступно на паузе или после завершения'
          }
          onClick={() => void onSave()}
        >
          {savingRecording ? 'Сохранение записи…' : 'Сохранить запись .crowdrec'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={controlsDisabled}
          onClick={() => void onConfirm()}
        >
          Сбросить
        </Button>
      </div>
    </ModalDialog>
  )
}
