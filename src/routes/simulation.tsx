import { createFileRoute } from '@tanstack/react-router'
import {
  SimulationWorkspace,
  type SimulationWorkspaceProps,
} from '@/features/simulation'

export const Route = createFileRoute('/simulation')({
  component: SimulationRoutePage,
})

function SimulationRoutePage() {
  return <SimulationWorkspace withRouteGuard />
}

export function SimulationPage(props: SimulationWorkspaceProps = {}) {
  return <SimulationWorkspace {...props} />
}
