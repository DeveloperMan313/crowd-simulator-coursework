import type {
  PointLoadState,
  SimulationAgentDescriptor,
  SimulationLaunchSnapshot,
} from '@/engine/core'
import type { MapEntity } from '@/models/map'
import {
  DEFAULT_MAX_DECODED_BLOCK_BYTES,
  MAX_METADATA_UNCOMPRESSED_BYTES,
  SENTINEL_UINT16,
  SNAPSHOT_KIND_CODES,
  decodeSnapshotRecord,
  decodeStoredMetadata,
  getSnapshotLayout,
  parseCrowdrecDirectory,
  parseCrowdrecHeader,
  pointStateFromRecord,
  type CrowdrecDirectoryEntry,
  type ParsedCrowdrecHeader,
  type SnapshotLayout,
} from './format'
import { gunzipBytesBounded } from './gzip'
import {
  CrowdrecFormatError,
  type CrowdrecFormatVersion,
  type RecordingMetadata,
  type RecordingSnapshot,
  type RecordingStatistics,
  type SnapshotKind,
} from './types'

export type CrowdrecInput = ArrayBuffer | ArrayBufferView | Blob

export interface ReadCrowdrecOptions {
  /** Сколько распакованных блоков держать в LRU-кэше. */
  readonly maxCachedBlocks?: number
  readonly maxMetadataBytes?: number
  readonly maxBlockRawBytes?: number
  /**
   * Проверять все gzip-блоки и снимки при открытии. По умолчанию true:
   * повреждённая запись отклоняется сразу. false оставляет ленивую проверку
   * при первом обращении к блоку/снимку.
   */
  readonly validateBlocksOnOpen?: boolean
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function inputToBytes(input: CrowdrecInput): Promise<Uint8Array> {
  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return new Uint8Array(await input.arrayBuffer())
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input)
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  throw new CrowdrecFormatError(
    'INVALID_INPUT',
    'Ожидался ArrayBuffer, типизированный массив или Blob',
  )
}

/**
 * Прочитанная запись .crowdrec с произвольным доступом к снимкам.
 * Блоки распаковываются по требованию и кэшируются в ограниченном LRU.
 */
export class CrowdrecRecording {
  readonly formatVersion: CrowdrecFormatVersion
  readonly metadata: RecordingMetadata
  readonly launch: SimulationLaunchSnapshot
  readonly agents: readonly SimulationAgentDescriptor[]
  readonly goalPointIds: readonly string[]
  readonly intervalSeconds: number
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly snapshotCount: number
  readonly blockCount: number
  readonly finalized: boolean
  readonly firstModelTimeMs: number
  readonly lastModelTimeMs: number

  private readonly bytes: Uint8Array
  private readonly directory: readonly CrowdrecDirectoryEntry[]
  private readonly layout: SnapshotLayout
  private readonly map: MapEntity
  private readonly maxCachedBlocks: number
  private readonly blockCache = new Map<number, Promise<Uint8Array>>()
  private readonly blockOrder: number[] = []
  private blocksDecoded = 0
  private snapshotsDecoded = 0

  /** @internal Создаётся через readCrowdrec. */
  constructor(
    bytes: Uint8Array,
    header: ParsedCrowdrecHeader,
    metadata: RecordingMetadata,
    directory: readonly CrowdrecDirectoryEntry[],
    layout: SnapshotLayout,
    maxCachedBlocks: number,
  ) {
    this.bytes = bytes
    this.formatVersion = header.version
    this.metadata = metadata
    this.launch = metadata.launch
    this.agents = metadata.agents
    this.goalPointIds = metadata.goalPointIds
    this.intervalSeconds = metadata.intervalSeconds
    this.periodStartMs = metadata.periodStartMs
    this.periodEndMs = metadata.periodEndMs
    this.snapshotCount = header.snapshotCount
    this.blockCount = header.blockCount
    this.finalized = header.finalized
    this.directory = directory
    this.layout = layout
    this.map = metadata.launch.map
    this.maxCachedBlocks = Math.max(1, Math.floor(maxCachedBlocks))
    this.firstModelTimeMs = directory[0]?.firstModelTimeMs ?? this.periodStartMs
    this.lastModelTimeMs =
      directory[directory.length - 1]?.lastModelTimeMs ?? this.periodStartMs
  }

  getStatistics(): RecordingStatistics {
    return {
      blocksDecoded: this.blocksDecoded,
      snapshotsDecoded: this.snapshotsDecoded,
      cachedBlocks: this.blockCache.size,
    }
  }

  getSnapshot(index: number): Promise<RecordingSnapshot> {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.snapshotCount) {
      throw new RangeError(
        `Индекс снимка ${index} вне диапазона 0..${this.snapshotCount - 1}`,
      )
    }
    return this.loadAndDecodeSnapshot(index)
  }

  /**
   * Индекс последнего снимка с модельным временем не позже timeMs.
   * До первого снимка выбирается первый, после последнего — последний.
   */
  async findSnapshotIndexAtTime(timeMs: number): Promise<number> {
    if (!Number.isFinite(timeMs)) {
      throw new RangeError('Модельное время должно быть конечным числом')
    }
    const entry = this.findBlockForTime(timeMs)
    const raw = await this.loadBlock(entry)
    const localIndex = this.findLocalIndexAtTime(entry, raw, timeMs)
    return entry.snapshotStart + localIndex
  }

  /**
   * Возвращает последний снимок с модельным временем не позже timeMs.
   * До первого снимка выбирается первый, после последнего — последний.
   */
  async getSnapshotAtTime(timeMs: number): Promise<RecordingSnapshot> {
    const index = await this.findSnapshotIndexAtTime(timeMs)
    return this.getSnapshot(index)
  }

  async validateAllBlocks(): Promise<void> {
    for (const entry of this.directory) {
      const raw = await this.decompressBlock(entry)
      this.validateBlockHeaders(entry, raw)
      for (let local = 0; local < entry.snapshotCount; local += 1) {
        const record = decodeSnapshotRecord(
          this.layout,
          raw,
          local * this.layout.stride,
        )
        this.validateDecodedValues(record)
      }
    }
  }

  private findBlockForTime(timeMs: number): CrowdrecDirectoryEntry {
    if (timeMs < this.directory[0]!.firstModelTimeMs) {
      return this.directory[0]!
    }
    let low = 0
    let high = this.directory.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      const entry = this.directory[mid]!
      if (entry.firstModelTimeMs <= timeMs) low = mid
      else high = mid - 1
    }
    return this.directory[low]!
  }

  private findLocalIndexAtTime(
    entry: CrowdrecDirectoryEntry,
    raw: Uint8Array,
    timeMs: number,
  ): number {
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    let low = 0
    let high = entry.snapshotCount - 1
    let result = 0
    while (low <= high) {
      const mid = (low + high) >> 1
      const snapshotTime = view.getFloat64(mid * this.layout.stride, true)
      if (snapshotTime <= timeMs) {
        result = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return result
  }

  private async loadAndDecodeSnapshot(index: number): Promise<RecordingSnapshot> {
    const entry = this.findBlockForIndex(index)
    const raw = await this.loadBlock(entry)
    return this.decodeSnapshot(raw, index - entry.snapshotStart, index)
  }

  private findBlockForIndex(index: number): CrowdrecDirectoryEntry {
    let low = 0
    let high = this.directory.length - 1
    while (low < high) {
      const mid = (low + high) >> 1
      const entry = this.directory[mid]!
      if (entry.snapshotStart + entry.snapshotCount > index) high = mid
      else low = mid + 1
    }
    return this.directory[low]!
  }

  private loadBlock(entry: CrowdrecDirectoryEntry): Promise<Uint8Array> {
    const cached = this.blockCache.get(entry.blockIndex)
    if (cached) {
      this.touchBlock(entry.blockIndex)
      return cached
    }
    const promise = (async () => {
      const raw = await this.decompressBlock(entry)
      this.validateBlockHeaders(entry, raw)
      this.blocksDecoded += 1
      return raw
    })()
    this.blockCache.set(entry.blockIndex, promise)
    this.touchBlock(entry.blockIndex)
    void promise.catch(() => {
      if (this.blockCache.get(entry.blockIndex) === promise) {
        this.blockCache.delete(entry.blockIndex)
        const orderIndex = this.blockOrder.indexOf(entry.blockIndex)
        if (orderIndex >= 0) this.blockOrder.splice(orderIndex, 1)
      }
    })
    while (this.blockCache.size > this.maxCachedBlocks) {
      const victim = this.blockOrder.find(
        (candidate) => candidate !== entry.blockIndex,
      )
      if (victim === undefined) break
      this.blockCache.delete(victim)
      this.blockOrder.splice(this.blockOrder.indexOf(victim), 1)
    }
    return promise
  }

  private touchBlock(blockIndex: number): void {
    const existing = this.blockOrder.indexOf(blockIndex)
    if (existing >= 0) this.blockOrder.splice(existing, 1)
    this.blockOrder.push(blockIndex)
  }

  private async decompressBlock(
    entry: CrowdrecDirectoryEntry,
  ): Promise<Uint8Array> {
    const compressed = this.bytes.subarray(
      entry.dataOffset,
      entry.dataOffset + entry.compressedSize,
    )
    try {
      return await gunzipBytesBounded(compressed, {
        expectedBytes: entry.rawSize,
        maxBytes: entry.rawSize,
      })
    } catch (error) {
      throw new CrowdrecFormatError(
        'CORRUPTED_DATA',
        `Не удалось распаковать блок ${entry.blockIndex}: ${errorMessage(error)}`,
      )
    }
  }

  private validateBlockHeaders(
    entry: CrowdrecDirectoryEntry,
    raw: Uint8Array,
  ): void {
    if (raw.length !== entry.rawSize) {
      throw new CrowdrecFormatError(
        'CORRUPTED_DATA',
        `Размер блока ${entry.blockIndex} не совпадает с каталогом`,
      )
    }
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    let previousTime = Number.NEGATIVE_INFINITY
    let previousStep = -1
    for (let local = 0; local < entry.snapshotCount; local += 1) {
      const base = local * this.layout.stride
      const time = view.getFloat64(base, true)
      const step = view.getUint32(base + 8, true)
      const kindCode = view.getUint8(base + 12)
      if (!Number.isFinite(time)) {
        throw new CrowdrecFormatError(
          'CORRUPTED_DATA',
          `Некорректное время снимка в блоке ${entry.blockIndex}`,
        )
      }
      if (time < previousTime) {
        throw new CrowdrecFormatError(
          'CORRUPTED_DATA',
          `Нарушен порядок времени в блоке ${entry.blockIndex}`,
        )
      }
      if (step < previousStep) {
        throw new CrowdrecFormatError(
          'CORRUPTED_DATA',
          `Нарушен порядок шагов в блоке ${entry.blockIndex}`,
        )
      }
      if (!KIND_CODES.has(kindCode)) {
        throw new CrowdrecFormatError(
          'CORRUPTED_DATA',
          `Неизвестный тип снимка в блоке ${entry.blockIndex}`,
        )
      }
      if (
        view.getUint8(base + 13) !== 0 ||
        view.getUint8(base + 14) !== 0 ||
        view.getUint8(base + 15) !== 0
      ) {
        throw new CrowdrecFormatError(
          'CORRUPTED_DATA',
          `Повреждён заголовок снимка в блоке ${entry.blockIndex}`,
        )
      }
      previousTime = time
      previousStep = step
    }
    const firstTime = view.getFloat64(0, true)
    const lastTime = view.getFloat64(
      (entry.snapshotCount - 1) * this.layout.stride,
      true,
    )
    if (
      firstTime !== entry.firstModelTimeMs ||
      lastTime !== entry.lastModelTimeMs
    ) {
      throw new CrowdrecFormatError(
        'CORRUPTED_DATA',
        `Время снимков не совпадает с каталогом в блоке ${entry.blockIndex}`,
      )
    }
  }

  private validateDecodedValues(
    record: ReturnType<typeof decodeSnapshotRecord>,
  ): void {
    const goalCount = this.goalPointIds.length
    const pointCount = this.layout.pointCount
    for (let index = 0; index < this.layout.agentCount; index += 1) {
      const goal = record.goalIndices[index]!
      if (goal !== SENTINEL_UINT16 && goal >= goalCount) {
        throw new CrowdrecFormatError(
          'INVALID_SNAPSHOT',
          `Ссылка на цель ${goal} вне словаря`,
        )
      }
      const inside = record.insideIndices[index]!
      if (inside !== SENTINEL_UINT16 && inside >= pointCount) {
        throw new CrowdrecFormatError(
          'INVALID_SNAPSHOT',
          `Ссылка на помещение ${inside} вне карты`,
        )
      }
    }
    for (let index = 0; index < pointCount; index += 1) {
      const point = record.points[index]!
      const capacity = this.map.points[index]?.room.capacity
      if (capacity === undefined || point.occupancy > capacity) {
        throw new CrowdrecFormatError(
          'INVALID_SNAPSHOT',
          'Занятость помещения превышает вместимость',
        )
      }
    }
    if (
      record.modelTimeMs < this.periodStartMs - 1e-3 ||
      record.modelTimeMs > this.periodEndMs + 1e-3
    ) {
      throw new CrowdrecFormatError(
        'INVALID_SNAPSHOT',
        'Модельное время снимка вне периода записи',
      )
    }
  }

  private decodeSnapshot(
    raw: Uint8Array,
    localIndex: number,
    globalIndex: number,
  ): RecordingSnapshot {
    const record = decodeSnapshotRecord(
      this.layout,
      raw,
      localIndex * this.layout.stride,
    )
    this.validateDecodedValues(record)
    this.snapshotsDecoded += 1
    const goalPointIds = Array.from(record.goalIndices, (index) =>
      index === SENTINEL_UINT16 ? null : (this.goalPointIds[index] ?? null),
    )
    const insidePointIds = Array.from(record.insideIndices, (index) =>
      index === SENTINEL_UINT16
        ? null
        : (this.map.points[index]?.id ?? null),
    )
    const points: PointLoadState[] = record.points.map((point, index) => {
      const mapPoint = this.map.points[index]
      if (!mapPoint) {
        throw new CrowdrecFormatError(
          'INVALID_SNAPSHOT',
          `Точка ${index} отсутствует на карте`,
        )
      }
      return pointStateFromRecord(this.map, mapPoint.id, point)
    })
    const kind: SnapshotKind = record.kind
    return {
      index: globalIndex,
      kind,
      step: record.step,
      modelTimeMs: record.modelTimeMs,
      elapsedSeconds: (record.modelTimeMs - this.periodStartMs) / 1000,
      count: this.layout.agentCount,
      state: {
        x: record.x,
        y: record.y,
        vx: record.vx,
        vy: record.vy,
        active: record.active,
      },
      goalPointIds,
      insidePointIds,
      points,
    }
  }
}

const KIND_CODES = new Set<number>(Object.values(SNAPSHOT_KIND_CODES))

/** Читает самодостаточный файл .crowdrec и проверяет его целостность. */
export async function readCrowdrec(
  input: CrowdrecInput,
  options: ReadCrowdrecOptions = {},
): Promise<CrowdrecRecording> {
  const bytes = await inputToBytes(input)
  const header = parseCrowdrecHeader(bytes)
  const maxMetadataBytes =
    options.maxMetadataBytes ?? MAX_METADATA_UNCOMPRESSED_BYTES
  const maxBlockRawBytes =
    options.maxBlockRawBytes ?? DEFAULT_MAX_DECODED_BLOCK_BYTES
  const metadataCompressed = bytes.subarray(
    header.metadataOffset,
    header.metadataOffset + header.metadataCompressedSize,
  )
  let metadataRaw: Uint8Array
  try {
    metadataRaw = await gunzipBytesBounded(metadataCompressed, {
      maxBytes: maxMetadataBytes,
    })
  } catch (error) {
    throw new CrowdrecFormatError(
      'INVALID_METADATA',
      `Не удалось распаковать метаданные: ${errorMessage(error)}`,
    )
  }
  const { metadata } = decodeStoredMetadata(metadataRaw)
  if (
    metadata.intervalSeconds !== header.intervalSeconds ||
    metadata.periodStartMs !== header.periodStartMs ||
    metadata.periodEndMs !== header.periodEndMs
  ) {
    throw new CrowdrecFormatError(
      'INVALID_METADATA',
      'Метаданные не совпадают с заголовком записи',
    )
  }
  const layout = getSnapshotLayout(
    metadata.agents.length,
    metadata.launch.map.points.length,
  )
  const directory = parseCrowdrecDirectory(
    bytes,
    header,
    layout.stride,
    maxBlockRawBytes,
  )
  for (let index = 0; index < directory.length; index += 1) {
    const entry = directory[index]!
    if (
      entry.firstModelTimeMs < metadata.periodStartMs - 1e-3 ||
      entry.lastModelTimeMs > metadata.periodEndMs + 1e-3
    ) {
      throw new CrowdrecFormatError(
        'INVALID_DIRECTORY',
        `Время блока ${index} вне периода эксперимента`,
      )
    }
  }
  const recording = new CrowdrecRecording(
    bytes,
    header,
    metadata,
    directory,
    layout,
    options.maxCachedBlocks ?? 2,
  )
  if (options.validateBlocksOnOpen !== false) {
    await recording.validateAllBlocks()
  }
  return recording
}
