import { SectionPage } from '@/components/section-page'
import { getSection } from '@/lib/sections'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/groups')({
  component: GroupsPage,
})

function GroupsPage() {
  return <SectionPage section={getSection('groups')} />
}
