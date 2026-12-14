import { createFileRoute } from '@tanstack/react-router'
import {
  GroupDialogs,
  GroupEditorPanel,
  GroupRouteGuard,
  GroupWorkspace,
  useGroupDocuments,
  type GroupDocumentsController,
} from '@/features/group-editor'

export const Route = createFileRoute('/groups')({
  component: GroupsRoutePage,
})

function GroupsPageView({
  documents,
  withRouteGuard,
}: {
  documents: GroupDocumentsController
  withRouteGuard: boolean
}) {
  return (
    <div className="flex h-[calc(100dvh-3.5625rem)] min-h-[32rem] w-full flex-col md:flex-row">
      <GroupEditorPanel documents={documents} />

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background p-3">
        <GroupWorkspace documents={documents} />
      </main>

      <GroupDialogs documents={documents} />
      {withRouteGuard && <GroupRouteGuard documents={documents} />}
    </div>
  )
}

function GroupsRoutePage() {
  const documents = useGroupDocuments()
  return <GroupsPageView documents={documents} withRouteGuard />
}

export function GroupsPage() {
  const documents = useGroupDocuments()
  return <GroupsPageView documents={documents} withRouteGuard={false} />
}
