import { useCallback, useEffect, useState, type MouseEvent } from 'react'
import { useBlocker } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { ScheduleModal } from './schedule-dialogs'
import type { ScheduleDocumentsController } from './use-schedule-documents'

interface RouteLocationLike {
  pathname: string
}

/**
 * Блокирует SPA-уход с /schedules при несохранённом черновике и даёт явный
 * выбор: сохранить и перейти, отбросить правки и перейти или остаться.
 */
export function ScheduleRouteGuard({
  documents,
  onBlockedChange,
}: {
  documents: ScheduleDocumentsController
  onBlockedChange?: (blocked: boolean) => void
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

  const blocked = blocker.status === 'blocked'

  useEffect(() => {
    onBlockedChange?.(blocked)
    return () => {
      onBlockedChange?.(false)
    }
  }, [blocked, onBlockedChange])

  useEffect(() => {
    if (leavingWithSave && !blocked) setLeavingWithSave(false)
  }, [blocked, leavingWithSave])

  if (!blocked) return null

  const handleDiscardAndLeave = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    documents.discardPendingChanges()
    blocker.proceed()
    setLeavingWithSave(false)
  }

  const handleSaveAndLeave = async (): Promise<void> => {
    setLeavingWithSave(true)
    try {
      const saved = await documents.saveCurrentSchedule()
      if (!saved) {
        blocker.reset()
        return
      }
      // Другой потребитель стора мог успеть внести новую правку, пока шло
      // сохранение; тогда уходить нельзя, пока черновик снова не сохранён.
      if (documents.hasUnsavedChangesNow()) {
        documents.notifyPendingChangesAfterSave()
        blocker.reset()
        return
      }
      blocker.proceed()
    } finally {
      setLeavingWithSave(false)
    }
  }

  const handleStay = (): void => {
    blocker.reset()
    setLeavingWithSave(false)
  }

  return (
    <ScheduleModal
      key="route-guard"
      titleId="schedule-navigation-unsaved-dialog-title"
      testId="navigation-unsaved-dialog"
    >
      <h2
        id="schedule-navigation-unsaved-dialog-title"
        className="text-base font-semibold"
      >
        Несохранённые изменения
      </h2>
      <p className="text-sm text-muted-foreground">
        Перейти на «{blocker.next?.pathname ?? 'другую страницу'}»? В текущем
        расписании есть несохранённые изменения.
      </p>
      <p className="text-xs text-muted-foreground">
        Сохраните расписание и перейдите, отбросьте правки или останьтесь на
        странице.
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
    </ScheduleModal>
  )
}
