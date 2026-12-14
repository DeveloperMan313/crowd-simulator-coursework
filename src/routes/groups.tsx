import { createFileRoute } from '@tanstack/react-router'
import {
  GroupDialogs,
  GroupEditorPanel,
  GroupWorkspace,
  useGroupDocuments,
} from '@/features/group-editor'

export const Route = createFileRoute('/groups')({
  component: GroupsPage,
})

export function GroupsPage() {
  const documents = useGroupDocuments()

  return (
    <div className="flex h-[calc(100dvh-3.5625rem)] min-h-[32rem] w-full flex-col md:flex-row">
      <GroupEditorPanel documents={documents} />

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background p-3">
        <GroupWorkspace documents={documents} />
      </main>

      <GroupDialogs documents={documents} />
    </div>
  )
}
