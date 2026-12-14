import { SectionPage } from '@/components/section-page'
import { getSection } from '@/lib/sections'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/simulation')({
  component: SimulationPage,
})

function SimulationPage() {
  return <SectionPage section={getSection('simulation')} />
}
