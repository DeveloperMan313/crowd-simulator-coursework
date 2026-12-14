import { useEffect, useRef, type ReactNode } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'

interface GroupModalProps {
  open: boolean
  onClose: () => void
  testId: string
  title: string
  description: ReactNode
  children?: ReactNode
}

/**
 * Обёртка модального диалога на Radix Dialog: удерживает фокус внутри,
 * делает фон недоступным для фокуса и указателя, закрывается по Esc и
 * возвращает фокус на элемент, с которого диалог открыли.
 */
export function GroupModal({
  open,
  onClose,
  testId,
  title,
  description,
  children,
}: GroupModalProps) {
  const previousFocusRef = useRef<HTMLElement | null>(
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  )

  const restorePreviousFocus = (): void => {
    const previous = previousFocusRef.current
    if (previous && previous.isConnected) previous.focus()
  }

  useEffect(() => {
    if (!open) return
    return () => {
      restorePreviousFocus()
      setTimeout(() => restorePreviousFocus(), 0)
    }
  }, [open])

  return (
    <DialogPrimitive.Root
      open={open}
      modal
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-foreground/30" />
        <DialogPrimitive.Content
          data-testid={testId}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            restorePreviousFocus()
          }}
          className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 space-y-3 rounded-lg border bg-card p-4 text-card-foreground shadow-lg outline-none"
        >
          <DialogPrimitive.Title className="text-base font-semibold">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="text-sm text-muted-foreground">
            {description}
          </DialogPrimitive.Description>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
