import { useCallback, useState, type MouseEvent } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { GroupModal } from './group-modal'
import type { GroupDocumentsController } from './use-group-documents'

interface RouteLocationLike {
  pathname: string
}

/**
 * Блокирует SPA-уход с /groups при несохранённых изменениях и даёт явное
 * решение: сохранить и перейти, отбросить правки и перейти или остаться.
 * После сохранения/отбрасывания черновик больше не считается несохранённым,
 * поэтому последующая перезагрузка другого маршрута не теряет данные молча.
 */
export function GroupRouteGuard({
  documents,
}: {
  documents: GroupDocumentsController
}) {
  const hasUnsavedChanges = documents.hasUnsavedChanges
  const [leavingWithSave, setLeavingWithSave] = useState(false)

  const shouldBlockFn = useCallback(
    (args: { current: RouteLocationLike; next: RouteLocationLike }) =>
      hasUnsavedChanges && args.current.pathname !== args.next.pathname,
    [hasUnsavedChanges],
  )

  const blocker = useBlocker({
    shouldBlockFn,
    withResolver: true,
    enableBeforeUnload: false,
  })

  if (blocker.status !== 'blocked') return null

  const handleDiscardAndLeave = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    documents.discardPendingChanges()
    blocker.proceed()
    setLeavingWithSave(false)
  }

  const handleSaveAndLeave = async (): Promise<void> => {
    setLeavingWithSave(true)
    try {
      const saved = await documents.saveCurrentGroup()
      if (saved) blocker.proceed()
      else blocker.reset()
    } finally {
      setLeavingWithSave(false)
    }
  }

  const handleStay = (): void => {
    blocker.reset()
    setLeavingWithSave(false)
  }

  return (
    <GroupModal
      open
      onClose={handleStay}
      testId="navigation-unsaved-dialog"
      title="Несохранённые изменения"
      description={`Перейти на «${blocker.next?.pathname ?? 'другую страницу'}»? В текущей группе есть несохранённые изменения.`}
    >
      <p className="text-xs text-muted-foreground">
        Сохраните группу и перейдите, отбросьте правки или останьтесь на странице.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={leavingWithSave}
          onClick={handleStay}
        >
          Остаться
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={leavingWithSave}
          onClick={handleDiscardAndLeave}
        >
          Продолжить без сохранения
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={leavingWithSave}
          onClick={() => void handleSaveAndLeave()}
        >
          Сохранить и перейти
        </Button>
      </div>
    </GroupModal>
  )
}
