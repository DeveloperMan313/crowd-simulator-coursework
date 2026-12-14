import type { MapEntity } from '@/models/map'
import { Button } from '@/components/ui/button'
import {
  buildMapConflictDiff,
  summarizeMapVersion,
  type ConflictRow,
  type MapVersionSummary,
} from './map-conflict-diff'
import { ModalDialog } from './modal-dialog'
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
    if (action.reason === 'imported') {
      return `Карта «${action.map.name}» уже импортирована в IndexedDB, но текущий черновик был изменён. Открыть импортированную карту и заменить текущие правки?`
    }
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
      return 'Сохранённая карта изменилась после показа конфликта. Ниже показана актуальная версия из хранилища — подтвердите замену именно её.'
    case 'deleted':
      return 'Сохранённая карта была удалена после показа конфликта. Подтвердите создание записи из импортируемого файла.'
  }
}

function isMapEntity(value: unknown): value is MapEntity {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<MapEntity>
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.name === 'string' &&
    typeof candidate.bounds === 'object' &&
    candidate.bounds !== null &&
    Array.isArray(candidate.obstacles) &&
    Array.isArray(candidate.points)
  )
}

function statusLabel(row: ConflictRow): string {
  switch (row.status) {
    case 'only-incoming':
      return 'только во входящей'
    case 'only-existing':
      return 'только в хранилище'
    case 'changed':
      return 'отличается'
    case 'same':
      return 'совпадает'
  }
}

function VersionSummaryCard({
  title,
  summary,
  testId,
}: {
  title: string
  summary: MapVersionSummary | null
  testId: string
}) {
  return (
    <div
      data-testid={testId}
      className="min-w-0 rounded-md border bg-muted/40 p-2 text-xs text-foreground"
    >
      <div className="mb-1 text-[11px] font-medium text-muted-foreground">{title}</div>
      {summary ? (
        <div className="space-y-0.5">
          <div className="truncate font-medium">
            {summary.name} · {summary.id}
          </div>
          <div className="text-[11px] text-muted-foreground">{summary.bounds}</div>
          <div className="text-[11px] text-muted-foreground">
            {summary.obstaclesCount} препр. · {summary.pointsCount} точек
          </div>
        </div>
      ) : (
        <div className="text-[11px] text-muted-foreground">запись отсутствует</div>
      )}
    </div>
  )
}

function ConflictDifferences({
  incoming,
  existing,
}: {
  incoming: MapEntity
  existing: MapEntity | null
}) {
  const diff = buildMapConflictDiff(incoming, existing)
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <VersionSummaryCard
          title="Входящая версия"
          summary={summarizeMapVersion(incoming)}
          testId="conflict-incoming-summary"
        />
        <VersionSummaryCard
          title="В хранилище"
          summary={diff.existingSummary}
          testId="conflict-existing-summary"
        />
      </div>
      {existing ? (
        <div data-testid="conflict-differences" className="space-y-1">
          <h3 className="text-xs font-semibold text-foreground">Различия версий</h3>
          {diff.hasDifferences ? (
            <ul className="max-h-64 space-y-1 overflow-y-auto pr-1 text-xs">
              {diff.differences.map((row) => (
                <li
                  key={row.key}
                  data-testid={`conflict-diff-${row.key}`}
                  className="rounded-md border border-[var(--canvas-point)]/40 bg-[var(--canvas-point)]/10 p-1.5"
                >
                  <div className="font-medium text-foreground">
                    {row.label}{' '}
                    <span className="font-normal text-muted-foreground">
                      ({statusLabel(row)})
                    </span>
                  </div>
                  <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-[11px]">
                    <span className="text-muted-foreground">Входящая:</span>
                    <span className="break-words">{row.incoming}</span>
                    <span className="text-muted-foreground">В хранилище:</span>
                    <span className="break-words">{row.existing}</span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p
              data-testid="conflict-no-differences"
              className="rounded-md border bg-muted/40 p-2 text-xs"
            >
              Содержимое входящей и сохранённой версий совпадает.
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Запись в хранилище отсутствует — будет создана входящая версия.
        </p>
      )}
    </div>
  )
}

export function MapDialogs({ documents }: MapDialogsProps) {
  const pendingReplacement = documents.pendingReplacement
  const pendingImport = documents.pendingImport
  const conflictIncoming =
    pendingImport && pendingImport.document.kind === 'map'
      ? pendingImport.document.data
      : null
  const conflictExisting =
    pendingImport && isMapEntity(pendingImport.existing) ? pendingImport.existing : null

  return (
    <>
      <ModalDialog
        open={pendingReplacement !== null}
        onOpenChange={(open) => {
          if (!open) documents.cancelPendingReplacement()
        }}
        title="Несохранённые изменения"
        description={
          pendingReplacement ? <p>{replacementDescription(pendingReplacement)}</p> : ''
        }
        testId="unsaved-dialog"
        fallbackFocusSelector={
          pendingReplacement?.kind === 'create'
            ? '[data-testid="map-create-button"]'
            : pendingReplacement?.kind === 'open'
              ? '[data-testid="map-open-button"]'
              : pendingReplacement?.kind === 'import'
                ? '[data-testid="map-import-button"]'
                : undefined
        }
      >
        {pendingReplacement && (
          <>
            <p className="text-xs text-muted-foreground">
              Сохраните текущую карту кнопкой «Сохранить» или продолжите без сохранения —
              несохранённые правки будут потеряны.
            </p>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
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
          </>
        )}
      </ModalDialog>

      <ModalDialog
        open={pendingImport !== null}
        onOpenChange={(open) => {
          if (!open && !documents.busy) void documents.resolveImportConflict('cancel')
        }}
        title="Конфликт ID при импорте"
        description={
          pendingImport ? <p>{conflictReasonText(pendingImport.reason)}</p> : ''
        }
        testId="import-conflict-dialog"
        fallbackFocusSelector='[data-testid="map-import-button"]'
      >
        {pendingImport && (
          <>
            {conflictIncoming && (
              <ConflictDifferences
                incoming={conflictIncoming}
                existing={conflictExisting}
              />
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              Замена выполняется с подтверждением актуального снимка записи. При изменении
              записи в другом месте конфликт появится снова с новыми данными.
            </p>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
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
          </>
        )}
      </ModalDialog>
    </>
  )
}
