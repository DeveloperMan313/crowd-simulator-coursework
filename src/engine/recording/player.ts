import {
  isSimulationSpeed,
  type SimulationAgentDescriptor,
  type SimulationSpeed,
} from '@/engine/core'
import type { CrowdrecRecording } from './reader'
import type {
  RecordingPlayerState,
  RecordingSelectedAgent,
  RecordingSnapshot,
} from './types'

export interface CrowdrecPlayerOptions {
  readonly speed?: SimulationSpeed
  readonly startTimeMs?: number
  readonly selectedAgentId?: string | null
}

export function findRecordingAgent(
  agents: readonly SimulationAgentDescriptor[],
  agentId: string,
): SimulationAgentDescriptor {
  const descriptor = agents.find((agent) => agent.agentId === agentId)
  if (!descriptor) {
    throw new RangeError(`Агент «${agentId}» отсутствует в записи`)
  }
  return descriptor
}

/** Данные выбранного агента в конкретном снимке записи. */
export function getRecordingSelectedAgent(
  snapshot: RecordingSnapshot,
  agents: readonly SimulationAgentDescriptor[],
  agentId: string | null,
): RecordingSelectedAgent | null {
  if (agentId === null) return null
  const descriptor = findRecordingAgent(agents, agentId)
  const index = descriptor.agentIndex
  if (
    index < 0 ||
    index >= snapshot.count ||
    index >= snapshot.state.x.length
  ) {
    throw new RangeError(`Состояние агента «${agentId}» отсутствует в снимке`)
  }
  const active = snapshot.state.active[index] === 1
  const rawX = snapshot.state.x[index]!
  const rawY = snapshot.state.y[index]!
  const rawVx = snapshot.state.vx[index]!
  const rawVy = snapshot.state.vy[index]!
  const vx = active ? rawVx : 0
  const vy = active ? rawVy : 0
  return {
    ...descriptor,
    position: { x: rawX, y: rawY },
    velocity: { x: vx, y: vy },
    speedMps: Math.hypot(vx, vy),
    active,
    phase: active ? 'on-map' : 'inside',
    goalPointId: snapshot.goalPointIds[index] ?? null,
    insidePointId: snapshot.insidePointIds[index] ?? null,
  }
}

/**
 * Состояние плеера без собственных таймеров: реальное время передаёт вызывающий
 * код через advance(deltaMs). Запись только читается, продолжение расчёта из
 * неё не предусмотрено.
 */
export class CrowdrecPlayer {
  readonly recording: CrowdrecRecording
  readonly firstModelTimeMs: number
  readonly lastModelTimeMs: number

  private playing = false
  private currentSpeed: SimulationSpeed
  private currentTimeMs: number
  private currentSnapshot: RecordingSnapshot
  private currentSelectedAgentId: string | null

  private constructor(
    recording: CrowdrecRecording,
    snapshot: RecordingSnapshot,
    startTimeMs: number,
    speed: SimulationSpeed,
    selectedAgentId: string | null,
  ) {
    this.recording = recording
    this.firstModelTimeMs = recording.firstModelTimeMs
    this.lastModelTimeMs = recording.lastModelTimeMs
    this.currentSnapshot = snapshot
    this.currentTimeMs = startTimeMs
    this.currentSpeed = speed
    this.currentSelectedAgentId = selectedAgentId
  }

  static async open(
    recording: CrowdrecRecording,
    options: CrowdrecPlayerOptions = {},
  ): Promise<CrowdrecPlayer> {
    const speed = options.speed ?? 1
    if (!isSimulationSpeed(speed)) {
      throw new RangeError(`Неподдерживаемая скорость плеера: ${String(speed)}`)
    }
    if (options.selectedAgentId !== undefined && options.selectedAgentId !== null) {
      findRecordingAgent(recording.agents, options.selectedAgentId)
    }
    const rawStart = options.startTimeMs ?? recording.firstModelTimeMs
    if (!Number.isFinite(rawStart)) {
      throw new RangeError('Стартовое модельное время должно быть конечным числом')
    }
    const startTimeMs = Math.min(
      recording.lastModelTimeMs,
      Math.max(recording.firstModelTimeMs, rawStart),
    )
    const snapshot = await recording.getSnapshotAtTime(startTimeMs)
    return new CrowdrecPlayer(
      recording,
      snapshot,
      startTimeMs,
      speed,
      options.selectedAgentId ?? null,
    )
  }

  get isPlaying(): boolean {
    return this.playing
  }

  get speed(): SimulationSpeed {
    return this.currentSpeed
  }

  get modelTimeMs(): number {
    return this.currentTimeMs
  }

  get snapshot(): RecordingSnapshot {
    return this.currentSnapshot
  }

  get selectedAgentId(): string | null {
    return this.currentSelectedAgentId
  }

  play(): void {
    if (this.currentTimeMs < this.lastModelTimeMs) {
      this.playing = true
    }
  }

  pause(): void {
    this.playing = false
  }

  setSpeed(speed: number): void {
    if (!isSimulationSpeed(speed)) {
      throw new RangeError(`Неподдерживаемая скорость плеера: ${String(speed)}`)
    }
    this.currentSpeed = speed
  }

  async seek(modelTimeMs: number): Promise<RecordingPlayerState> {
    if (!Number.isFinite(modelTimeMs)) {
      throw new RangeError('Модельное время должно быть конечным числом')
    }
    const target = Math.min(
      this.lastModelTimeMs,
      Math.max(this.firstModelTimeMs, modelTimeMs),
    )
    await this.updateSnapshotForTime(target)
    this.currentTimeMs = target
    if (this.playing && target >= this.lastModelTimeMs) {
      this.playing = false
    }
    return this.getState()
  }

  async advance(realDeltaMs: number): Promise<RecordingPlayerState> {
    if (!Number.isFinite(realDeltaMs) || realDeltaMs < 0) {
      throw new RangeError('Шаг реального времени должен быть неотрицательным конечным числом')
    }
    if (!this.playing || realDeltaMs === 0) return this.getState()
    const nextTime = Math.min(
      this.lastModelTimeMs,
      this.currentTimeMs + realDeltaMs * this.currentSpeed,
    )
    if (nextTime !== this.currentTimeMs) {
      await this.updateSnapshotForTime(nextTime)
      this.currentTimeMs = nextTime
    }
    if (this.currentTimeMs >= this.lastModelTimeMs) {
      this.playing = false
    }
    return this.getState()
  }

  selectAgent(agentId: string | null): RecordingSelectedAgent | null {
    if (agentId !== null) {
      findRecordingAgent(this.recording.agents, agentId)
    }
    this.currentSelectedAgentId = agentId
    return getRecordingSelectedAgent(
      this.currentSnapshot,
      this.recording.agents,
      this.currentSelectedAgentId,
    )
  }

  getState(): RecordingPlayerState {
    const selectedAgent = getRecordingSelectedAgent(
      this.currentSnapshot,
      this.recording.agents,
      this.currentSelectedAgentId,
    )
    return {
      playing: this.playing,
      speed: this.currentSpeed,
      modelTimeMs: this.currentTimeMs,
      snapshotIndex: this.currentSnapshot.index,
      snapshotTimeMs: this.currentSnapshot.modelTimeMs,
      snapshot: this.currentSnapshot,
      firstModelTimeMs: this.firstModelTimeMs,
      lastModelTimeMs: this.lastModelTimeMs,
      selectedAgentId: this.currentSelectedAgentId,
      selectedAgent,
    }
  }

  private async updateSnapshotForTime(timeMs: number): Promise<void> {
    const index = await this.recording.findSnapshotIndexAtTime(timeMs)
    if (index === this.currentSnapshot.index) return
    this.currentSnapshot = await this.recording.getSnapshot(index)
  }
}

export function createCrowdrecPlayer(
  recording: CrowdrecRecording,
  options?: CrowdrecPlayerOptions,
): Promise<CrowdrecPlayer> {
  return CrowdrecPlayer.open(recording, options)
}
