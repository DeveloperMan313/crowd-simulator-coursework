import type {
  PointLoadState,
  SimulationAgentDescriptor,
  SimulationLaunchSnapshot,
  SimulationStepHooks,
  SimulationStepObservation,
} from '@/engine/core'
import {
  SENTINEL_UINT16,
  buildCrowdrecBytes,
  createStoredMetadata,
  encodeSnapshotRecord,
  encodeStoredMetadata,
  getSnapshotLayout,
  type SnapshotLayout,
} from './format'
import { gzipBytes } from './gzip'
import {
  CrowdrecFormatError,
  type FlatRecordingSnapshot,
  type RecordingMetadata,
  type RecordingSnapshotSource,
  type RecordingStepHookOptions,
  type SimulationRecorderOptions,
  type SnapshotKind,
} from './types'

const DEFAULT_MAX_SNAPSHOTS_PER_BLOCK = 32
const DEFAULT_MAX_BLOCK_RAW_BYTES = 1024 * 1024
const ANCHOR_EPSILON_MS = 1e-6
const TIME_BOUNDS_EPSILON_MS = 1e-3

interface SealedBlock {
  readonly snapshotStart: number
  readonly snapshotCount: number
  readonly firstModelTimeMs: number
  readonly lastModelTimeMs: number
  readonly rawSize: number
  readonly compressed: Promise<Uint8Array>
}

interface NormalizedSnapshot {
  readonly step: number
  readonly modelTimeMs: number
  readonly count: number
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly vx: ArrayLike<number>
  readonly vy: ArrayLike<number>
  readonly active: ArrayLike<number>
  readonly goalPointIds: readonly (string | null)[]
  readonly points: readonly PointLoadState[]
  readonly insidePointIds: readonly (string | null)[] | undefined
}

function normalizeSnapshotSource(
  source: RecordingSnapshotSource,
): NormalizedSnapshot {
  if ('state' in source) {
    return {
      step: source.step,
      modelTimeMs: source.modelTimeMs,
      count: source.count,
      x: source.state.x,
      y: source.state.y,
      vx: source.state.vx,
      vy: source.state.vy,
      active: source.state.active,
      goalPointIds: source.goalPointIds,
      points: source.points,
      insidePointIds: undefined,
    }
  }
  return {
    step: source.step,
    modelTimeMs: source.modelTimeMs,
    count: source.count,
    x: source.x,
    y: source.y,
    vx: source.vx,
    vy: source.vy,
    active: source.active,
    goalPointIds: source.goalPointIds,
    points: source.points,
    insidePointIds: source.insidePointIds,
  }
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const result = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

function requirePositiveIntOption(
  value: number | undefined,
  fallback: number,
  label: string,
): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} должно быть положительным целым числом`)
  }
  return value
}

/**
 * Непрерывная запись эксперимента: снимки привязаны к абсолютным моментам
 * модельного времени periodStart + k * interval, а не к реальному времени или
 * множителю скорости. Снимки кодируются компактными типизированными блоками и
 * сжимаются gzip по мере заполнения; экспорт на паузе не меняет продолжение.
 */
export class SimulationRecorder {
  readonly launch: SimulationLaunchSnapshot
  readonly metadata: RecordingMetadata
  readonly intervalSeconds: number
  readonly intervalMs: number
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly agents: readonly SimulationAgentDescriptor[]
  readonly goalPointIds: readonly string[]
  readonly maxSnapshotsPerBlock: number
  readonly maxBlockRawBytes: number

  private readonly metadataBytes: Uint8Array
  private readonly layout: SnapshotLayout
  private readonly goalIdToIndex: Map<string, number>
  private readonly pointIdToIndex: Map<string, number>
  private readonly agentCount: number
  private readonly pointCount: number
  private readonly totalSteps: number
  private readonly insidePointIndices: Uint16Array
  private readonly roomOccupancy: Uint32Array

  private blocks: SealedBlock[] = []
  private sealedSnapshotCount = 0
  private pendingChunks: Uint8Array[] = []
  private pendingRawBytes = 0
  private pendingCount = 0
  private pendingFirstModelTimeMs: number | null = null
  private pendingLastModelTimeMs: number | null = null
  private totalSnapshotCount = 0
  private lastSnapshotTimeMs: number | null = null
  private nextAnchorIndex = 1
  private finalized = false
  private finalizedBytes: Promise<Uint8Array> | null = null
  private metadataCompressedPromise: Promise<Uint8Array> | null = null

  constructor(
    launch: SimulationLaunchSnapshot,
    options: SimulationRecorderOptions,
  ) {
    if (!Number.isFinite(options.intervalSeconds) || options.intervalSeconds <= 0) {
      throw new RangeError('Интервал записи должен быть положительным конечным числом')
    }
    const stored = createStoredMetadata(launch, options.intervalSeconds)
    this.launch = stored.launch
    this.metadata = {
      launch: stored.launch,
      agents: stored.agents,
      goalPointIds: stored.goalPointIds,
      intervalSeconds: stored.intervalSeconds,
      seed: stored.seed,
      periodStartMs: stored.periodStartMs,
      periodEndMs: stored.periodEndMs,
    }
    this.intervalSeconds = stored.intervalSeconds
    this.intervalMs = stored.intervalSeconds * 1000
    this.periodStartMs = stored.periodStartMs
    this.periodEndMs = stored.periodEndMs
    this.agents = stored.agents
    this.goalPointIds = stored.goalPointIds
    this.maxSnapshotsPerBlock = requirePositiveIntOption(
      options.maxSnapshotsPerBlock,
      DEFAULT_MAX_SNAPSHOTS_PER_BLOCK,
      'maxSnapshotsPerBlock',
    )
    this.maxBlockRawBytes = requirePositiveIntOption(
      options.maxBlockRawBytes,
      DEFAULT_MAX_BLOCK_RAW_BYTES,
      'maxBlockRawBytes',
    )
    this.agentCount = stored.agents.length
    this.pointCount = stored.launch.map.points.length
    const stepMs = stored.launch.appliedSettings.stepSeconds * 1000
    this.totalSteps = Math.max(
      0,
      Math.floor(
        (stored.periodEndMs - stored.periodStartMs) / stepMs + 1e-9,
      ),
    )
    this.layout = getSnapshotLayout(this.agentCount, this.pointCount)
    this.goalIdToIndex = new Map(
      stored.goalPointIds.map((id, index) => [id, index]),
    )
    this.pointIdToIndex = new Map(
      stored.launch.map.points.map((point, index) => [point.id, index]),
    )
    this.insidePointIndices = new Uint16Array(this.agentCount)
    this.insidePointIndices.fill(SENTINEL_UINT16)
    this.roomOccupancy = new Uint32Array(this.pointCount)
    this.metadataBytes = encodeStoredMetadata(stored)
  }

  get snapshotCount(): number {
    return this.totalSnapshotCount
  }

  get isFinalized(): boolean {
    return this.finalized
  }

  /** Текущее число снимков, ещё не сжатых в отдельный блок. */
  get pendingSnapshotCount(): number {
    return this.pendingCount
  }

  /**
   * Подключение к SimulationRun/воркеру. Работает и при renderEnabled=false:
   * запись не зависит от отрисовки.
   */
  createStepHook(
    options?: RecordingStepHookOptions | (() => RecordingSnapshotSource),
  ): SimulationStepHooks {
    const captureState =
      typeof options === 'function' ? options : options?.captureState
    return {
      onStep: (observation) => {
        this.observeStep(observation, captureState)
      },
    }
  }

  observeStep(
    observation: SimulationStepObservation,
    captureState?: () => RecordingSnapshotSource,
  ): void {
    if (this.finalized) {
      throw new Error('Запись уже финализирована')
    }
    this.applyRoomEvents(observation)
    // Считаем относительное время по номеру шага, а не вычитанием больших
    // абсолютных отметок времени: иначе округление Float64 около даты
    // эксперимента превышает допуск сетки и якоря теряются.
    const stepMs = observation.dtSeconds * 1000
    const elapsedMs = observation.completedSteps * stepMs
    const toleranceMs = Math.max(
      ANCHOR_EPSILON_MS,
      Math.abs(elapsedMs) * 1e-12,
    )
    const due =
      this.nextAnchorIndex * this.intervalMs <= elapsedMs + toleranceMs
    if (due) {
      const next =
        Math.floor((elapsedMs + toleranceMs) / this.intervalMs) + 1
      this.nextAnchorIndex = Math.max(this.nextAnchorIndex + 1, next)
    }
    const isFinalStep = observation.completedSteps >= this.totalSteps
    if (!due && !isFinalStep) return

    const source = captureState
      ? captureState()
      : this.buildObservationSnapshot(observation)
    this.recordSnapshot(source, isFinalStep ? 'final' : 'interval')
  }

  recordInitialSnapshot(source: RecordingSnapshotSource): boolean {
    return this.recordSnapshot(source, 'initial')
  }

  captureSnapshot(
    source: RecordingSnapshotSource,
    kind: SnapshotKind = 'manual',
  ): boolean {
    return this.recordSnapshot(source, kind)
  }

  /**
   * Добавляет снимок. Время должно быть неубывающим; повторный снимок в то же
   * модельное время игнорируется, чтобы не дублировать состояние при паузе.
   */
  recordSnapshot(
    source: RecordingSnapshotSource,
    kind: SnapshotKind = 'manual',
  ): boolean {
    if (this.finalized) {
      throw new Error('Запись уже финализирована')
    }
    const normalized = normalizeSnapshotSource(source)
    if (normalized.count !== this.agentCount) {
      throw new RangeError(
        `Снимок содержит ${normalized.count} агентов, ожидалось ${this.agentCount}`,
      )
    }
    if (!Number.isFinite(normalized.modelTimeMs)) {
      throw new RangeError('Модельное время снимка должно быть конечным числом')
    }
    if (
      normalized.modelTimeMs < this.periodStartMs - TIME_BOUNDS_EPSILON_MS ||
      normalized.modelTimeMs > this.periodEndMs + TIME_BOUNDS_EPSILON_MS
    ) {
      throw new RangeError('Модельное время снимка вне периода эксперимента')
    }
    if (!Number.isSafeInteger(normalized.step) || normalized.step < 0) {
      throw new RangeError('Номер шага снимка должен быть неотрицательным целым')
    }
    if (this.lastSnapshotTimeMs !== null) {
      if (normalized.modelTimeMs < this.lastSnapshotTimeMs) {
        throw new RangeError('Снимки должны идти в порядке неубывания модельного времени')
      }
      if (normalized.modelTimeMs === this.lastSnapshotTimeMs) {
        return false
      }
    }
    if (normalized.goalPointIds.length !== this.agentCount) {
      throw new RangeError(
        `Число целей агентов ${normalized.goalPointIds.length} не совпадает с ${this.agentCount}`,
      )
    }
    const goalIndices = new Uint16Array(this.agentCount)
    for (let index = 0; index < this.agentCount; index += 1) {
      const goalId = normalized.goalPointIds[index] ?? null
      if (goalId === null) {
        goalIndices[index] = SENTINEL_UINT16
        continue
      }
      const goalIndex = this.goalIdToIndex.get(goalId)
      if (goalIndex === undefined) {
        throw new RangeError(`Цель «${goalId}» отсутствует в метаданных записи`)
      }
      goalIndices[index] = goalIndex
    }
    const pointsById = new Map(normalized.points.map((point) => [point.pointId, point]))
    if (normalized.points.length !== this.pointCount) {
      throw new RangeError(
        `Снимок содержит ${normalized.points.length} помещений, ожидалось ${this.pointCount}`,
      )
    }
    const pointRecords: {
      occupancy: number
      entryQueueLength: number
      exitQueueLength: number
    }[] = []
    for (const mapPoint of this.launch.map.points) {
      const point = pointsById.get(mapPoint.id)
      if (!point) {
        throw new RangeError(`В снимке отсутствует состояние точки «${mapPoint.id}»`)
      }
      if (
        !Number.isSafeInteger(point.occupancy) ||
        point.occupancy < 0 ||
        point.occupancy > mapPoint.room.capacity
      ) {
        throw new RangeError(
          `Некорректная занятость помещения «${mapPoint.id}»`,
        )
      }
      if (
        !Number.isSafeInteger(point.entryQueueLength) ||
        point.entryQueueLength < 0 ||
        !Number.isSafeInteger(point.exitQueueLength) ||
        point.exitQueueLength < 0
      ) {
        throw new RangeError(`Некорректная длина очереди помещения «${mapPoint.id}»`)
      }
      pointRecords.push({
        occupancy: point.occupancy,
        entryQueueLength: point.entryQueueLength,
        exitQueueLength: point.exitQueueLength,
      })
    }
    let insideIndices = this.insidePointIndices
    if (normalized.insidePointIds) {
      if (normalized.insidePointIds.length !== this.agentCount) {
        throw new RangeError(
          `Число помещений агентов не совпадает с ${this.agentCount}`,
        )
      }
      insideIndices = new Uint16Array(this.agentCount)
      for (let index = 0; index < this.agentCount; index += 1) {
        const pointId = normalized.insidePointIds[index] ?? null
        if (pointId === null) {
          insideIndices[index] = SENTINEL_UINT16
          this.insidePointIndices[index] = SENTINEL_UINT16
          continue
        }
        const pointIndex = this.pointIdToIndex.get(pointId)
        if (pointIndex === undefined) {
          throw new RangeError(
            `Помещение «${pointId}» отсутствует в метаданных записи`,
          )
        }
        insideIndices[index] = pointIndex
        this.insidePointIndices[index] = pointIndex
      }
    }
    const record = encodeSnapshotRecord(this.layout, {
      kind,
      step: normalized.step,
      modelTimeMs: normalized.modelTimeMs,
      x: normalized.x,
      y: normalized.y,
      vx: normalized.vx,
      vy: normalized.vy,
      active: normalized.active,
      goalIndices,
      insideIndices,
      points: pointRecords,
    })
    this.pendingChunks.push(record)
    this.pendingRawBytes += record.length
    this.pendingCount += 1
    if (this.pendingFirstModelTimeMs === null) {
      this.pendingFirstModelTimeMs = normalized.modelTimeMs
    }
    this.pendingLastModelTimeMs = normalized.modelTimeMs
    this.totalSnapshotCount += 1
    this.lastSnapshotTimeMs = normalized.modelTimeMs
    if (
      this.pendingCount >= this.maxSnapshotsPerBlock ||
      this.pendingRawBytes >= this.maxBlockRawBytes
    ) {
      this.sealPendingBlock()
    }
    return true
  }

  /**
   * Собирает корректный .crowdrec из уже записанных снимков. Вызов не меняет
   * состояние записи: после экспорта на паузе расчёт и запись продолжаются.
   */
  async exportRecording(): Promise<Uint8Array> {
    if (this.finalized && this.finalizedBytes) {
      return this.finalizedBytes
    }
    return this.buildFile(this.finalized)
  }

  /**
   * Финализирует запись. Если передан источник текущего состояния, он
   * добавляется как финальный снимок (если время новее последнего снимка).
   */
  async finalize(source?: RecordingSnapshotSource): Promise<Uint8Array> {
    if (this.finalized) {
      return this.exportRecording()
    }
    if (source) {
      this.recordSnapshot(source, 'final')
    }
    this.finalized = true
    const promise = this.buildFile(true)
    this.finalizedBytes = promise
    return promise
  }

  private applyRoomEvents(observation: SimulationStepObservation): void {
    for (const event of observation.roomEvents) {
      const pointIndex = this.pointIdToIndex.get(event.pointId)
      if (pointIndex === undefined) {
        throw new CrowdrecFormatError(
          'INVALID_SNAPSHOT',
          `Событие помещения ссылается на неизвестную точку «${event.pointId}»`,
        )
      }
      if (event.agentIndex < 0 || event.agentIndex >= this.agentCount) {
        throw new CrowdrecFormatError(
          'INVALID_SNAPSHOT',
          `Событие помещения ссылается на неизвестного агента ${event.agentIndex}`,
        )
      }
      const capacity = this.launch.map.points[pointIndex]!.room.capacity
      if (event.kind === 'entry') {
        this.insidePointIndices[event.agentIndex] = pointIndex
        this.roomOccupancy[pointIndex] = Math.min(
          capacity,
          (this.roomOccupancy[pointIndex] ?? 0) + 1,
        )
      } else {
        this.insidePointIndices[event.agentIndex] = SENTINEL_UINT16
        this.roomOccupancy[pointIndex] = Math.max(
          0,
          (this.roomOccupancy[pointIndex] ?? 0) - 1,
        )
      }
    }
  }

  private buildObservationSnapshot(
    observation: SimulationStepObservation,
  ): FlatRecordingSnapshot {
    const points: PointLoadState[] = this.launch.map.points.map((point, index) => {
      const occupancy = this.roomOccupancy[index] ?? 0
      return {
        pointId: point.id,
        name: point.name,
        position: { x: point.position.x, y: point.position.y },
        capacity: point.room.capacity,
        throughput: point.room.throughput,
        occupancy,
        freeCapacity: Math.max(0, point.room.capacity - occupancy),
        entryQueueLength: 0,
        exitQueueLength: 0,
      }
    })
    return {
      step: observation.completedSteps,
      modelTimeMs: observation.modelTimeMs,
      count: observation.state.x.length,
      x: observation.state.x,
      y: observation.state.y,
      vx: observation.state.vx,
      vy: observation.state.vy,
      active: observation.activeMask,
      goalPointIds: observation.goalPointIds,
      points,
    }
  }

  private sealPendingBlock(): void {
    if (this.pendingCount === 0) return
    const raw = concatChunks(this.pendingChunks, this.pendingRawBytes)
    const compressed = gzipBytes(raw)
    void compressed.catch(() => undefined)
    this.blocks.push({
      snapshotStart: this.sealedSnapshotCount,
      snapshotCount: this.pendingCount,
      firstModelTimeMs: this.pendingFirstModelTimeMs ?? this.periodStartMs,
      lastModelTimeMs: this.pendingLastModelTimeMs ?? this.periodStartMs,
      rawSize: raw.length,
      compressed,
    })
    this.sealedSnapshotCount += this.pendingCount
    this.pendingChunks = []
    this.pendingRawBytes = 0
    this.pendingCount = 0
    this.pendingFirstModelTimeMs = null
    this.pendingLastModelTimeMs = null
  }

  private getMetadataCompressed(): Promise<Uint8Array> {
    if (!this.metadataCompressedPromise) {
      const promise = gzipBytes(this.metadataBytes)
      void promise.catch(() => undefined)
      this.metadataCompressedPromise = promise
    }
    return this.metadataCompressedPromise
  }

  private async buildFile(finalizedFlag: boolean): Promise<Uint8Array> {
    if (this.totalSnapshotCount === 0) {
      throw new Error('В записи ещё нет снимков')
    }
    // Синхронно фиксируем слой снимков на момент вызова до первого await.
    const snapshotBlocks = this.blocks.slice()
    if (this.pendingCount > 0) {
      const raw = concatChunks(this.pendingChunks, this.pendingRawBytes)
      const compressed = gzipBytes(raw)
      void compressed.catch(() => undefined)
      snapshotBlocks.push({
        snapshotStart: this.sealedSnapshotCount,
        snapshotCount: this.pendingCount,
        firstModelTimeMs: this.pendingFirstModelTimeMs ?? this.periodStartMs,
        lastModelTimeMs: this.pendingLastModelTimeMs ?? this.periodStartMs,
        rawSize: raw.length,
        compressed,
      })
    }
    const metadataPromise = this.getMetadataCompressed()
    const metadataCompressed = await metadataPromise
    const compressedBlocks = await Promise.all(
      snapshotBlocks.map((block) => block.compressed),
    )
    return buildCrowdrecBytes({
      finalized: finalizedFlag,
      intervalSeconds: this.intervalSeconds,
      periodStartMs: this.periodStartMs,
      periodEndMs: this.periodEndMs,
      metadataCompressed,
      blocks: snapshotBlocks.map((block, index) => ({
        snapshotStart: block.snapshotStart,
        snapshotCount: block.snapshotCount,
        firstModelTimeMs: block.firstModelTimeMs,
        lastModelTimeMs: block.lastModelTimeMs,
        rawSize: block.rawSize,
        compressed: compressedBlocks[index]!,
      })),
    })
  }

}
