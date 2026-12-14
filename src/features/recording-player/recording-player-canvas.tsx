import { useMemo } from 'react'
import type {
  SelectedAgentDetails,
  SimulationStateSnapshot,
} from '@/engine/core'
import type {
  CrowdrecRecording,
  RecordingSelectedAgent,
  RecordingSnapshot,
} from '@/engine/recording'
import type { Agent } from '@/models/group'
import { SimulationCanvas } from '@/features/simulation-canvas'

export interface RecordingPlayerCanvasProps {
  readonly recording: CrowdrecRecording
  readonly snapshot: RecordingSnapshot
  readonly selectedAgent: RecordingSelectedAgent | null
  readonly onSelectAgent: (agentId: string | null) => void
}

function toCanvasSelectedAgent(
  selected: RecordingSelectedAgent | null,
): SelectedAgentDetails | null {
  if (!selected) return null
  const status: SelectedAgentDetails['status'] =
    selected.phase === 'inside'
      ? 'inside'
      : selected.goalPointId
        ? 'moving'
        : 'waiting'
  return {
    agentId: selected.agentId,
    agentIndex: selected.agentIndex,
    groupId: selected.groupId,
    fullName: selected.fullName,
    radiusM: selected.radiusM,
    maxSpeedMps: selected.maxSpeedMps,
    accelerationMps2: selected.accelerationMps2,
    phase: selected.phase,
    status,
    position: selected.position,
    velocity: selected.velocity,
    speedMps: selected.speedMps,
    goalPointId: selected.goalPointId,
    targetRecordId: null,
    targetOccurrenceIndex: null,
    insidePointId: selected.insidePointId,
    exitRequested: false,
    anchorPointId: selected.startPointId,
    route: null,
  }
}

export function RecordingPlayerCanvas({
  recording,
  snapshot,
  selectedAgent,
  onSelectAgent,
}: RecordingPlayerCanvasProps) {
  const agents = useMemo<readonly Agent[]>(
    () =>
      recording.agents.map((agent) => ({
        id: agent.agentId,
        fullName: agent.fullName,
        radiusM: agent.radiusM,
        maxSpeedMps: agent.maxSpeedMps,
        accelerationMps2: agent.accelerationMps2,
      })),
    [recording],
  )

  const canvasSnapshot = useMemo<SimulationStateSnapshot>(
    () => ({
      step: snapshot.step,
      modelTimeMs: snapshot.modelTimeMs,
      elapsedSeconds: snapshot.elapsedSeconds,
      periodStartMs: recording.periodStartMs,
      periodEndMs: recording.periodEndMs,
      count: snapshot.count,
      state: snapshot.state,
      goalPointIds: snapshot.goalPointIds,
      points: snapshot.points,
      unreachableCount: 0,
      unreachableAgentIds: [],
      unreachableGoalCount: 0,
      unreachableGoalIds: [],
      selectedAgent: toCanvasSelectedAgent(selectedAgent),
    }),
    [recording.periodEndMs, recording.periodStartMs, selectedAgent, snapshot],
  )

  return (
    <div
      data-testid="recording-canvas"
      className="relative h-full w-full [&_[data-testid=simulation-agent-info]]:hidden"
    >
      <SimulationCanvas
        map={recording.launch.map}
        snapshot={canvasSnapshot}
        agents={agents}
        onSelectAgent={onSelectAgent}
        className="h-full w-full"
        ariaLabel="Просмотр записи .crowdrec"
      />
    </div>
  )
}
