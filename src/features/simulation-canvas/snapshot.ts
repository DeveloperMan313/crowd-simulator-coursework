import type {
  PointLoadState,
  SelectedAgentDetails,
  SimulationStateSnapshot,
} from '@/engine/core'
import type {
  SnapshotMessage,
  SimulationControllerSnapshotView,
} from '@/engine/worker'

/**
 * Принимаемые представления снимка: сообщение Worker, состояние движка или
 * результат SimulationController.getLastSnapshot(). Компонент нормализует их
 * к одному кадру, чтобы панель и слой не зависели от транспорта.
 */
export type SimulationCanvasSnapshot =
  | SnapshotMessage
  | SimulationStateSnapshot
  | SimulationControllerSnapshotView

export interface SimulationFrame {
  readonly step: number
  readonly modelTimeMs: number
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly runId: string | null
  readonly count: number
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly vx: ArrayLike<number>
  readonly vy: ArrayLike<number>
  readonly active: ArrayLike<number>
  readonly points: readonly PointLoadState[]
  readonly goalPointIds: readonly (string | null)[]
  readonly selectedAgent: SelectedAgentDetails | null
}

export interface NormalizedSimulationSnapshot {
  readonly frame: SimulationFrame | null
  readonly selectedAgent: SelectedAgentDetails | null
}

function fromMessage(message: SnapshotMessage): SimulationFrame {
  return {
    step: message.step,
    modelTimeMs: message.modelTimeMs,
    periodStartMs: message.periodStartMs,
    periodEndMs: message.periodEndMs,
    runId: message.runId,
    count: message.count,
    x: message.x,
    y: message.y,
    vx: message.vx,
    vy: message.vy,
    active: message.active,
    points: message.points,
    goalPointIds: message.goalPointIds,
    selectedAgent: message.selectedAgent,
  }
}

function fromStateSnapshot(snapshot: SimulationStateSnapshot): SimulationFrame {
  return {
    step: snapshot.step,
    modelTimeMs: snapshot.modelTimeMs,
    periodStartMs: snapshot.periodStartMs,
    periodEndMs: snapshot.periodEndMs,
    runId: null,
    count: snapshot.count,
    x: snapshot.state.x,
    y: snapshot.state.y,
    vx: snapshot.state.vx,
    vy: snapshot.state.vy,
    active: snapshot.state.active,
    points: snapshot.points,
    goalPointIds: snapshot.goalPointIds,
    selectedAgent: snapshot.selectedAgent,
  }
}

function isControllerView(
  snapshot: SimulationCanvasSnapshot,
): snapshot is SimulationControllerSnapshotView {
  return 'snapshot' in snapshot
}

function isStateSnapshot(
  snapshot: SimulationCanvasSnapshot,
): snapshot is SimulationStateSnapshot {
  return 'state' in snapshot
}

export function normalizeSimulationSnapshot(
  snapshot: SimulationCanvasSnapshot | null | undefined,
): NormalizedSimulationSnapshot {
  if (!snapshot) return { frame: null, selectedAgent: null }

  if (isControllerView(snapshot)) {
    const message = snapshot.snapshot
    if (!message) {
      return { frame: null, selectedAgent: snapshot.selectedAgent }
    }
    return {
      frame: fromMessage(message),
      selectedAgent: snapshot.selectedAgent ?? message.selectedAgent,
    }
  }

  if (isStateSnapshot(snapshot)) {
    return {
      frame: fromStateSnapshot(snapshot),
      selectedAgent: snapshot.selectedAgent,
    }
  }

  return {
    frame: fromMessage(snapshot),
    selectedAgent: snapshot.selectedAgent,
  }
}
