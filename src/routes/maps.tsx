import { SectionPage } from '@/components/section-page'
import { getSection } from '@/lib/sections'
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/maps')({
  component: MapsPage,
})

function MapsPage() {
  return <SectionPage section={getSection('maps')} />
}
