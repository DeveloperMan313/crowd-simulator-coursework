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
  /** Поколение воспроизведения: pause/достижение конца отменяют старые advance. */
  private playEpoch = 0
  /** Номер последнего advance; устаревшие запросы не коммитят время и кадр. */
  private advanceToken = 0
  /** Цель последнего ещё не подтверждённого advance для цепочки частых кадров. */
  private pendingAdvanceTimeMs: number | null = null
  /** Номер последнего seek; старый seek не перезаписывает новый. */
  private seekToken = 0
  private pendingSeekToken: number | null = null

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
    if (this.currentTimeMs < this.lastModelTimeMs && !this.playing) {
      this.playing = true
      this.playEpoch += 1
      this.pendingAdvanceTimeMs = null
    }
  }

  pause(): void {
    if (!this.playing) return
    this.playing = false
    this.playEpoch += 1
    this.advanceToken += 1
    this.pendingAdvanceTimeMs = null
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
    const token = ++this.seekToken
    this.pendingSeekToken = token
    // Явная перемотка отменяет незавершённые advance: они не должны вернуть
    // старое время после того, как пользователь уже выбрал новый момент.
    this.advanceToken += 1
    this.pendingAdvanceTimeMs = null
    try {
      const index = await this.recording.findSnapshotIndexAtTime(target)
      if (token !== this.seekToken) return this.getState()
      const nextSnapshot =
        index === this.currentSnapshot.index
          ? this.currentSnapshot
          : await this.recording.getSnapshot(index)
      if (token !== this.seekToken) return this.getState()
      if (this.pendingSeekToken === token) this.pendingSeekToken = null
      this.currentSnapshot = nextSnapshot
      this.currentTimeMs = target
      if (this.playing && target >= this.lastModelTimeMs) {
        this.playing = false
        this.playEpoch += 1
        this.advanceToken += 1
        this.pendingAdvanceTimeMs = null
      }
      return this.getState()
    } catch (error) {
      if (token === this.seekToken && this.pendingSeekToken === token) {
        this.pendingSeekToken = null
      }
      if (token !== this.seekToken) return this.getState()
      throw error
    }
  }

  async advance(realDeltaMs: number): Promise<RecordingPlayerState> {
    if (!Number.isFinite(realDeltaMs) || realDeltaMs < 0) {
      throw new RangeError('Шаг реального времени должен быть неотрицательным конечным числом')
    }
    if (!this.playing || realDeltaMs === 0) return this.getState()
    // Пока выполняется явный seek, не двигаем старую шкалу; после его
    // завершения следующие кадры продолжатся от выбранного момента.
    if (this.pendingSeekToken !== null) return this.getState()
    const playEpoch = this.playEpoch
    const token = ++this.advanceToken
    const baseTimeMs = Math.max(
      this.currentTimeMs,
      this.pendingAdvanceTimeMs ?? this.currentTimeMs,
    )
    const nextTime = Math.min(
      this.lastModelTimeMs,
      baseTimeMs + realDeltaMs * this.currentSpeed,
    )
    this.pendingAdvanceTimeMs = nextTime
    try {
      const index = await this.recording.findSnapshotIndexAtTime(nextTime)
      if (!this.isAdvanceCurrent(playEpoch, token)) {
        return this.getState()
      }
      let nextSnapshot = this.currentSnapshot
      if (index !== this.currentSnapshot.index) {
        nextSnapshot = await this.recording.getSnapshot(index)
        if (!this.isAdvanceCurrent(playEpoch, token)) {
          return this.getState()
        }
      }
      this.currentSnapshot = nextSnapshot
      this.currentTimeMs = nextTime
      this.pendingAdvanceTimeMs = null
      if (nextTime >= this.lastModelTimeMs) {
        this.playing = false
        this.playEpoch += 1
        this.advanceToken += 1
      }
      return this.getState()
    } catch (error) {
      if (token === this.advanceToken) {
        this.pendingAdvanceTimeMs = null
      }
      throw error
    }
  }

  private isAdvanceCurrent(playEpoch: number, token: number): boolean {
    return (
      this.playing &&
      playEpoch === this.playEpoch &&
      token === this.advanceToken &&
      this.pendingSeekToken === null
    )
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

}

export function createCrowdrecPlayer(
  recording: CrowdrecRecording,
  options?: CrowdrecPlayerOptions,
): Promise<CrowdrecPlayer> {
  return CrowdrecPlayer.open(recording, options)
}
