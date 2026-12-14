import { useRef, type ReactNode } from 'react'
import { Dialog } from 'radix-ui'
import { cn } from '@/lib/utils'

interface ModalDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: ReactNode
  testId: string
  children: ReactNode
  className?: string
}

/**
 * Модальное окно на Radix Dialog: удерживает фокус внутри, скрывает фон
 * от вспомогательных технологий и возвращает фокус на элемент открытия.
 */
export function ModalDialog({
  open,
  onOpenChange,
  title,
  description,
  testId,
  children,
  className,
}: ModalDialogProps) {
  const previousFocusRef = useRef<HTMLElement | null>(null)

  const capturePreviousFocus = (): void => {
    const active = document.activeElement
    previousFocusRef.current = active instanceof HTMLElement ? active : null
  }

  const restorePreviousFocus = (event: Event): void => {
    event.preventDefault()
    const target = previousFocusRef.current
    previousFocusRef.current = null
    if (target && target.isConnected) {
      target.focus({ preventScroll: true })
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          data-testid={`${testId}-overlay`}
          className="fixed inset-0 z-50 bg-foreground/30"
        />
        <Dialog.Content
          data-testid={testId}
          onOpenAutoFocus={capturePreviousFocus}
          onCloseAutoFocus={restorePreviousFocus}
          className={cn(
            'fixed top-1/2 left-1/2 z-50 w-[min(calc(100vw-2rem),42rem)] max-h-[min(calc(100dvh-2rem),48rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-card p-4 text-card-foreground shadow-lg outline-none',
            className,
          )}
        >
          <Dialog.Title className="mb-2 text-base font-semibold">{title}</Dialog.Title>
          <Dialog.Description asChild>
            <div className="space-y-3 text-sm text-muted-foreground">{description}</div>
          </Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
