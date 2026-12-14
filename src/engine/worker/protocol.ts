import type {
  AppliedSimulationSettings,
  PointLoadState,
  SelectedAgentDetails,
  SimulationAgentDescriptor,
  SimulationLaunchInput,
  SimulationLaunchValidation,
  SimulationPreparationProgress,
  SimulationRunStatus,
  SimulationSnapshotStatus,
  SimulationSpeed,
} from '@/engine/core'
import type { ExperimentPeriod } from '@/models/schedule'

export const SIMULATION_PROTOCOL_VERSION = 1 as const

interface ProtocolEnvelope {
  readonly protocolVersion: typeof SIMULATION_PROTOCOL_VERSION
}

interface CommandEnvelope extends ProtocolEnvelope {
  readonly runId: string
  readonly requestId?: string
}

export interface LaunchMessage extends CommandEnvelope {
  readonly kind: 'launch'
  readonly input: SimulationLaunchInput
}

export interface CancelPreparationMessage extends CommandEnvelope {
  readonly kind: 'cancelPreparation'
}

export interface PauseMessage extends CommandEnvelope {
  readonly kind: 'pause'
}

export interface ResumeMessage extends CommandEnvelope {
  readonly kind: 'resume'
}

export interface ResetMessage extends CommandEnvelope {
  readonly kind: 'reset'
}

export interface SetSpeedMessage extends CommandEnvelope {
  readonly kind: 'setSpeed'
  readonly speed: number
}

export interface SelectAgentMessage extends CommandEnvelope {
  readonly kind: 'selectAgent'
  readonly agentId: string | null
}

export interface RequestSnapshotMessage extends CommandEnvelope {
  readonly kind: 'requestSnapshot'
}

export interface AckSnapshotMessage extends ProtocolEnvelope {
  readonly kind: 'ackSnapshot'
  readonly runId: string
  readonly sequence: number
}

export type SimulationCommandKind =
  | 'launch'
  | 'cancelPreparation'
  | 'pause'
  | 'resume'
  | 'reset'
  | 'setSpeed'
  | 'selectAgent'
  | 'requestSnapshot'

export type ControllerToWorkerMessage =
  | LaunchMessage
  | CancelPreparationMessage
  | PauseMessage
  | ResumeMessage
  | ResetMessage
  | SetSpeedMessage
  | SelectAgentMessage
  | RequestSnapshotMessage
  | AckSnapshotMessage

export interface LaunchRejectedMessage extends ProtocolEnvelope {
  readonly kind: 'launchRejected'
  readonly runId: string
  readonly requestId?: string
  readonly validation: SimulationLaunchValidation
}

export interface PreparationProgressMessage extends ProtocolEnvelope {
  readonly kind: 'preparationProgress'
  readonly runId: string
  readonly status: SimulationRunStatus
  readonly progress: SimulationPreparationProgress
}

export interface PreparedMessage extends ProtocolEnvelope {
  readonly kind: 'prepared'
  readonly runId: string
  readonly status: SimulationSnapshotStatus
  readonly appliedSettings: AppliedSimulationSettings
  readonly agents: readonly SimulationAgentDescriptor[]
  readonly period: ExperimentPeriod
  readonly seed: number
  readonly pointIds: readonly string[]
  readonly goalPointIds: readonly string[]
  readonly unreachableGoalIds: readonly string[]
  readonly unreachableGoalCount: number
}

export interface SnapshotMessage extends ProtocolEnvelope {
  readonly kind: 'snapshot'
  readonly runId: string
  readonly sequence: number
  readonly status: SimulationSnapshotStatus
  readonly step: number
  readonly modelTimeMs: number
  readonly elapsedSeconds: number
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly seed: number
  readonly speed: SimulationSpeed
  readonly count: number
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
  readonly active: Uint8Array
  readonly goalPointIds: readonly (string | null)[]
  readonly points: readonly PointLoadState[]
  readonly unreachableCount: number
  readonly unreachableAgentIds: readonly number[]
  readonly unreachableGoalCount: number
  readonly selectedAgent: SelectedAgentDetails | null
  readonly renderEnabled: boolean
}

export interface CommandResultMessage extends ProtocolEnvelope {
  readonly kind: 'commandResult'
  readonly runId: string | null
  readonly requestId?: string
  readonly command: SimulationCommandKind
  readonly ok: boolean
  readonly status: SimulationRunStatus
  readonly code?: string
  readonly message?: string
}

export interface WorkerErrorMessage extends ProtocolEnvelope {
  readonly kind: 'error'
  readonly runId: string | null
  readonly requestId?: string
  readonly status: SimulationRunStatus
  readonly code: string
  readonly message: string
}

export type WorkerToControllerMessage =
  | LaunchRejectedMessage
  | PreparationProgressMessage
  | PreparedMessage
  | SnapshotMessage
  | CommandResultMessage
  | WorkerErrorMessage

export function isWorkerToControllerMessage(
  value: unknown,
): value is WorkerToControllerMessage {
  if (!value || typeof value !== 'object') return false
  const message = value as Record<string, unknown>
  return (
    message.protocolVersion === SIMULATION_PROTOCOL_VERSION &&
    typeof message.kind === 'string'
  )
}

export function isSnapshotMessage(
  message: WorkerToControllerMessage,
): message is SnapshotMessage {
  return message.kind === 'snapshot'
}
