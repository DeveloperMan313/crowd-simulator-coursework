import { Dialog } from 'radix-ui'
import { Button } from '@/components/ui/button'
import type { ZonePendingAction } from './types'

export interface ZoneConfirmDialogProps {
  readonly pending: ZonePendingAction | null
  readonly busy?: boolean
  readonly onConfirm: () => void
  readonly onCancel: () => void
}

function dialogText(action: ZonePendingAction): {
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
} {
  const label = action.zone.name || action.zone.id
  if (action.kind === 'create') {
    return {
      title: 'Подтверждение новой зоны',
      description: `Добавить зону «${label}» (${action.zone.id}) на паузе? Она начнёт наблюдение с текущего модельного времени; прошедшие шаги не пересчитываются, остальные зоны сохранят метрики.`,
      confirmLabel: 'Добавить зону',
    }
  }
  if (action.kind === 'update') {
    return {
      title: 'Сброс метрик изменяемой зоны',
      description: `Изменить зону «${label}» (${action.zone.id}) и сбросить её накопленные метрики? Наблюдение этой зоны начнётся с текущего модельного времени; остальные зоны не изменятся.`,
      confirmLabel: 'Сбросить метрики и изменить',
    }
  }
  return {
    title: 'Удаление зоны',
    description: `Удалить зону «${label}» (${action.zone.id})? Её накопленные метрики будут удалены; остальные зоны не изменятся.`,
    confirmLabel: 'Удалить зону',
  }
}

export function ZoneConfirmDialog({
  pending,
  busy = false,
  onConfirm,
  onCancel,
}: ZoneConfirmDialogProps) {
  if (!pending) return null
  const text = dialogText(pending)
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          data-testid="zone-confirm-dialog-overlay"
          className="fixed inset-0 z-50 bg-foreground/30"
        />
        <Dialog.Content
          data-testid="zone-confirm-dialog"
          className="fixed top-1/2 left-1/2 z-50 w-[min(calc(100vw-2rem),32rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-card p-4 text-card-foreground shadow-lg outline-none"
        >
          <Dialog.Title className="text-base font-semibold">
            {text.title}
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-sm text-muted-foreground">
            {text.description}
          </Dialog.Description>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="zone-confirm-cancel"
              disabled={busy}
              onClick={onCancel}
            >
              Отмена
            </Button>
            <Button
              type="button"
              size="sm"
              variant={pending.kind === 'delete' ? 'destructive' : 'default'}
              data-testid="zone-confirm-accept"
              disabled={busy}
              onClick={onConfirm}
            >
              {text.confirmLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
