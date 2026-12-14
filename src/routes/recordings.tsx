import { SectionPage } from '@/components/section-page'
import { getSection } from '@/lib/sections'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/recordings')({
  component: RecordingsPage,
})

function RecordingsPage() {
  return <SectionPage section={getSection('recordings')} />
}
