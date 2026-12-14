import { useCallback, useEffect } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { ModalDialog } from '@/features/map-editor-ui/modal-dialog'

interface RouteLocationLike {
  pathname: string
}

export function SimulationRouteGuard({
  active,
  onBlockedChange,
}: {
  active: boolean
  onBlockedChange?: (blocked: boolean) => void
}) {
  const shouldBlockFn = useCallback(
    (args: { current: RouteLocationLike; next: RouteLocationLike }) =>
      active && args.current.pathname !== args.next.pathname,
    [active],
  )

  const blocker = useBlocker({
    shouldBlockFn,
    withResolver: true,
    enableBeforeUnload: false,
  })

  const blocked = blocker.status === 'blocked'

  useEffect(() => {
    onBlockedChange?.(blocked)
    return () => {
      onBlockedChange?.(false)
    }
  }, [blocked, onBlockedChange])

  if (!blocked) return null

  const handleStay = (): void => {
    blocker.reset()
  }

  const handleLeave = (): void => {
    blocker.proceed()
  }

  return (
    <ModalDialog
      open
      onOpenChange={(open) => {
        if (!open) handleStay()
      }}
      title="Эксперимент не завершён"
      description={
        <span>
          Перейти на «{blocker.next?.pathname ?? 'другую страницу'}»? Текущий
          эксперимент и его состояние будут потеряны.
        </span>
      }
      testId="simulation-navigation-dialog"
    >
      <p className="text-xs text-muted-foreground">
        Останьтесь на странице, чтобы сохранить ход эксперимента, или явно
        покиньте её — тогда Worker будет остановлен.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleStay}
        >
          Остаться
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          onClick={handleLeave}
        >
          Покинуть страницу
        </Button>
      </div>
    </ModalDialog>
  )
}
