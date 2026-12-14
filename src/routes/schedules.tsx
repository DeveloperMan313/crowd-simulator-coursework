import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import {
  ScheduleDialogs,
  ScheduleEditorPanel,
  ScheduleRouteGuard,
  ScheduleWorkspace,
  useScheduleDocuments,
  type ScheduleDocumentsController,
} from '@/features/schedule-editor'

export const Route = createFileRoute('/schedules')({
  component: SchedulesRoutePage,
})

function SchedulesPageView({
  documents,
  withRouteGuard,
}: {
  documents: ScheduleDocumentsController
  withRouteGuard: boolean
}) {
  const [routeBlocked, setRouteBlocked] = useState(false)
  const hasDialog = Boolean(
    routeBlocked ||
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
      {withRouteGuard && (
        <ScheduleRouteGuard
          documents={documents}
          onBlockedChange={setRouteBlocked}
        />
      )}
    </div>
  )
}

function SchedulesRoutePage() {
  const documents = useScheduleDocuments()
  return <SchedulesPageView documents={documents} withRouteGuard />
}

export function SchedulesPage() {
  const documents = useScheduleDocuments()
  return <SchedulesPageView documents={documents} withRouteGuard={false} />
}
