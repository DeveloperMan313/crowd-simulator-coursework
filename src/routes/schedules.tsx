import { createFileRoute } from '@tanstack/react-router'
import {
  ScheduleDialogs,
  ScheduleEditorPanel,
  ScheduleWorkspace,
  useScheduleDocuments,
} from '@/features/schedule-editor'

export const Route = createFileRoute('/schedules')({
  component: SchedulesPage,
})

export function SchedulesPage() {
  const documents = useScheduleDocuments()
  const hasDialog = Boolean(
    documents.pendingMapChange ||
      documents.pendingReplacement ||
      documents.pendingImport,
  )

  return (
    <div className="flex h-[calc(100dvh-3.5625rem)] min-h-[32rem] w-full flex-col md:flex-row">
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row"
        aria-hidden={hasDialog ? true : undefined}
        inert={hasDialog ? true : undefined}
        data-testid="schedules-background"
      >
        <ScheduleEditorPanel documents={documents} />

        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background p-3">
          <ScheduleWorkspace documents={documents} />
        </main>
      </div>

      <ScheduleDialogs documents={documents} />
    </div>
  )
}
