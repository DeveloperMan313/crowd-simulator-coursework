import { createFileRoute } from '@tanstack/react-router'
import { RecordingPlayerWorkspace } from '@/features/recording-player'

export const Route = createFileRoute('/recordings')({
  component: RecordingsRoutePage,
})

function RecordingsRoutePage() {
  return <RecordingPlayerWorkspace />
}

export function RecordingsPage() {
  return <RecordingPlayerWorkspace />
}
