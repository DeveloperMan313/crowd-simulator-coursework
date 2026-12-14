import { SectionPage } from '@/components/section-page'
import { getSection } from '@/lib/sections'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/schedules')({
  component: SchedulesPage,
})

function SchedulesPage() {
  return <SectionPage section={getSection('schedules')} />
}
