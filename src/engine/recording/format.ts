import { z } from 'zod'
import type {
  PointLoadState,
  SimulationAgentDescriptor,
  SimulationLaunchSnapshot,
} from '@/engine/core'
import { createScheduleAgents } from '@/engine/schedules'
import { GroupSchema } from '@/models/group'
import { MapSchema, type MapEntity } from '@/models/map'
import { ExperimentPeriodSchema, ScheduleSchema } from '@/models/schedule'
import { tryParseLocalDateTime } from '@/models/time'
import {
  CROWDREC_DIRECTORY_ENTRY_SIZE,
  CROWDREC_FORMAT_VERSION,
  CROWDREC_HEADER_SIZE,
  CROWDREC_LEGACY_FORMAT_VERSION,
  CROWDREC_LEGACY_HEADER_SIZE,
  CROWDREC_MAGIC,
  CrowdrecFormatError,
  type CrowdrecFormatVersion,
  type RecordingMetadata,
  type SnapshotKind,
} from './types'

export const SENTINEL_UINT16 = 0xffff
export const MAX_DICTIONARY_ENTRIES = 0xfffe
export const MAX_METADATA_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
export const DEFAULT_MAX_DECODED_BLOCK_BYTES = 256 * 1024 * 1024
const TIME_BOUNDS_TOLERANCE_MS = 1e-3
const METADATA_SCHEMA_VERSION = 1 as const
const HEADER_RESERVED_OFFSET = 64
const HEADER_CHECKSUM_OFFSET = 68
const HEADER_CHECKSUM_COVERED_BYTES = 68

let crc32Table: Uint32Array | null = null

function getCrc32Table(): Uint32Array {
  if (crc32Table) return crc32Table
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  crc32Table = table
  return table
}

function crc32(bytes: Uint8Array, length: number): number {
  const table = getCrc32Table()
  let crc = 0xffffffff
  for (let index = 0; index < length; index += 1) {
    const byte = bytes[index] ?? 0
    crc = (table[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export const SNAPSHOT_KIND_CODES: Readonly<Record<SnapshotKind, number>> = {
  initial: 0,
  interval: 1,
  manual: 2,
  final: 3,
}

export interface StoredRecordingMetadata {
  readonly kind: 'crowdrec-metadata'
  readonly version: typeof METADATA_SCHEMA_VERSION
  readonly launch: SimulationLaunchSnapshot
  readonly agents: readonly SimulationAgentDescriptor[]
  readonly goalPointIds: readonly string[]
  readonly intervalSeconds: number
  readonly seed: number
  readonly periodStartMs: number
  readonly periodEndMs: number
}

const AppliedSimulationSettingsSchema = z.strictObject({
  seed: z.number().int().finite(),
  stepFrequencyHz: z.number().finite().positive(),
  stepSeconds: z.number().finite().positive(),
  cellSizeM: z.number().finite().positive(),
  neighborRadiusM: z.number().finite().positive(),
  neighborAngleDeg: z.number().finite().gt(0).lt(180),
  followWeight: z.number().finite().nonnegative(),
  separationWeight: z.number().finite().nonnegative(),
  overlapToleranceM: z.number().finite().nonnegative(),
  collisionIterations: z.number().int().finite().positive(),
  pathTimeMargin: z.number().finite().positive(),
  roomCapacity: z.number().int().finite().positive(),
  roomThroughput: z.number().finite().positive(),
})

const AgentDescriptorSchema = z.strictObject({
  agentIndex: z.number().int().nonnegative(),
  agentId: z.string().min(1),
  groupId: z.string().min(1),
  fullName: z.string(),
  radiusM: z.number().finite().positive(),
  maxSpeedMps: z.number().finite().positive(),
  accelerationMps2: z.number().finite().positive(),
  startPointId: z.string().min(1),
})

const LaunchSnapshotSchema = z.strictObject({
  map: MapSchema,
  groups: z.array(GroupSchema),
  schedule: ScheduleSchema,
  period: ExperimentPeriodSchema,
  appliedSettings: AppliedSimulationSettingsSchema,
  renderEnabled: z.boolean(),
})

const StoredMetadataSchema = z.strictObject({
  kind: z.literal('crowdrec-metadata'),
  version: z.literal(METADATA_SCHEMA_VERSION),
  launch: LaunchSnapshotSchema,
  agents: z.array(AgentDescriptorSchema),
  goalPointIds: z.array(z.string().min(1)),
  intervalSeconds: z.number().finite().positive(),
  seed: z.number().int().finite(),
  periodStartMs: z.number().finite(),
  periodEndMs: z.number().finite(),
})

function metadataError(message: string): CrowdrecFormatError {
  return new CrowdrecFormatError('INVALID_METADATA', message)
}

function validateSemantics(stored: StoredRecordingMetadata): RecordingMetadata {
  const { launch } = stored
  const periodStartMs = tryParseLocalDateTime(launch.period.start)
  const periodEndMs = tryParseLocalDateTime(launch.period.end)
  if (periodStartMs === null || periodEndMs === null || periodEndMs <= periodStartMs) {
    throw metadataError('Некорректный период эксперимента в метаданных')
  }
  if (periodStartMs !== stored.periodStartMs || periodEndMs !== stored.periodEndMs) {
    throw metadataError('Границы периода не совпадают с метаданными')
  }
  if (stored.seed !== launch.appliedSettings.seed) {
    throw metadataError('Seed не совпадает с применёнными настройками')
  }
  if (
    Math.abs(
      launch.appliedSettings.stepSeconds -
        1 / launch.appliedSettings.stepFrequencyHz,
    ) >
      1e-9 * Math.max(1, launch.appliedSettings.stepSeconds)
  ) {
    throw metadataError('stepSeconds не соответствует stepFrequencyHz')
  }
  if (launch.map.id !== launch.schedule.mapId) {
    throw metadataError('Карта не соответствует расписанию')
  }
  if (launch.map.points.length > MAX_DICTIONARY_ENTRIES) {
    throw metadataError('Слишком много точек карты для индексов снимков')
  }

  let rosterAgents: ReturnType<typeof createScheduleAgents>
  try {
    rosterAgents = createScheduleAgents({
      map: launch.map,
      schedule: launch.schedule,
      groups: launch.groups,
    })
  } catch (error) {
    throw metadataError(
      error instanceof Error
        ? `Некорректный состав агентов: ${error.message}`
        : 'Некорректный состав агентов',
    )
  }
  if (rosterAgents.length === 0) {
    throw metadataError('В эксперименте нет активных агентов')
  }
  if (stored.agents.length !== rosterAgents.length) {
    throw metadataError('Число описаний агентов не совпадает с расписанием')
  }
  const fullNames = new Map<string, string>()
  for (const group of launch.groups) {
    for (const member of group.members) {
      fullNames.set(member.id, member.fullName)
    }
  }
  const seenAgentIds = new Set<string>()
  for (let index = 0; index < rosterAgents.length; index += 1) {
    const expected = rosterAgents[index]!
    const actual = stored.agents[index]
    if (!actual) throw metadataError(`Описание агента ${index} отсутствует`)
    if (actual.agentIndex !== index) {
      throw metadataError(`Нарушен порядок описаний агентов на позиции ${index}`)
    }
    if (seenAgentIds.has(actual.agentId)) {
      throw metadataError(`Повторяющийся идентификатор агента: ${actual.agentId}`)
    }
    seenAgentIds.add(actual.agentId)
    if (
      actual.agentId !== expected.id ||
      actual.groupId !== expected.groupId ||
      actual.fullName !== (fullNames.get(expected.id) ?? '') ||
      actual.radiusM !== expected.radiusM ||
      actual.maxSpeedMps !== expected.maxSpeedMps ||
      actual.accelerationMps2 !== expected.accelerationMps2 ||
      actual.startPointId !== expected.startPointId
    ) {
      throw metadataError(`Описание агента ${index} не соответствует группам и расписанию`)
    }
  }

  const expectedGoals: string[] = []
  const seenGoals = new Set<string>()
  for (const record of launch.schedule.records) {
    if (seenGoals.has(record.destinationPointId)) continue
    seenGoals.add(record.destinationPointId)
    expectedGoals.push(record.destinationPointId)
  }
  if (expectedGoals.length > MAX_DICTIONARY_ENTRIES) {
    throw metadataError('Слишком много целей для индексов снимков')
  }
  if (stored.goalPointIds.length !== expectedGoals.length) {
    throw metadataError('Словарь целей не совпадает с расписанием')
  }
  for (let index = 0; index < expectedGoals.length; index += 1) {
    if (stored.goalPointIds[index] !== expectedGoals[index]) {
      throw metadataError('Словарь целей не совпадает с расписанием')
    }
  }
  if (stored.goalPointIds.length > MAX_DICTIONARY_ENTRIES) {
    throw metadataError('Слишком много целей для индексов снимков')
  }
  return {
    launch: stored.launch,
    agents: stored.agents,
    goalPointIds: stored.goalPointIds,
    intervalSeconds: stored.intervalSeconds,
    seed: stored.seed,
    periodStartMs: stored.periodStartMs,
    periodEndMs: stored.periodEndMs,
  }
}

/** Создаёт самодостаточные метаданные записи из снимка запуска. */
export function createStoredMetadata(
  launch: SimulationLaunchSnapshot,
  intervalSeconds: number,
): StoredRecordingMetadata {
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
    throw new RangeError('Интервал записи должен быть положительным конечным числом')
  }
  const periodStartMs = tryParseLocalDateTime(launch.period.start)
  const periodEndMs = tryParseLocalDateTime(launch.period.end)
  if (periodStartMs === null || periodEndMs === null || periodEndMs <= periodStartMs) {
    throw new RangeError('Некорректный период эксперимента')
  }
  const cloned = structuredClone(launch)
  const fullNames = new Map<string, string>()
  for (const group of cloned.groups) {
    for (const member of group.members) {
      fullNames.set(member.id, member.fullName)
    }
  }
  const roster = createScheduleAgents({
    map: cloned.map,
    schedule: cloned.schedule,
    groups: cloned.groups,
  })
  const agents: SimulationAgentDescriptor[] = roster.map((agent) => ({
    agentIndex: agent.index,
    agentId: agent.id,
    groupId: agent.groupId,
    fullName: fullNames.get(agent.id) ?? '',
    radiusM: agent.radiusM,
    maxSpeedMps: agent.maxSpeedMps,
    accelerationMps2: agent.accelerationMps2,
    startPointId: agent.startPointId,
  }))
  const goalPointIds: string[] = []
  const seen = new Set<string>()
  for (const record of cloned.schedule.records) {
    if (seen.has(record.destinationPointId)) continue
    seen.add(record.destinationPointId)
    goalPointIds.push(record.destinationPointId)
  }
  const stored: StoredRecordingMetadata = {
    kind: 'crowdrec-metadata',
    version: METADATA_SCHEMA_VERSION,
    launch: cloned,
    agents,
    goalPointIds,
    intervalSeconds,
    seed: cloned.appliedSettings.seed,
    periodStartMs,
    periodEndMs,
  }
  // Повторная проверка схемы гарантирует, что запись можно будет прочитать.
  validateSemantics(StoredMetadataSchema.parse(stored))
  return stored
}

export function encodeStoredMetadata(stored: StoredRecordingMetadata): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(stored))
}

export function decodeStoredMetadata(bytes: Uint8Array): {
  stored: StoredRecordingMetadata
  metadata: RecordingMetadata
} {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw metadataError('Метаданные не являются корректным UTF-8')
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(text)
  } catch {
    throw metadataError('Метаданные не являются корректным JSON')
  }
  const parsed = StoredMetadataSchema.safeParse(parsedJson)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const path = first?.path.join('.') ?? ''
    throw metadataError(
      `Повреждённые метаданные${path ? ` (${path})` : ''}: ${first?.message ?? 'неверная структура'}`,
    )
  }
  const stored = parsed.data as StoredRecordingMetadata
  const metadata = validateSemantics(stored)
  return { stored, metadata }
}

export interface SnapshotLayout {
  readonly agentCount: number
  readonly pointCount: number
  readonly stride: number
  readonly activeOffset: number
  readonly activeBytes: number
  readonly goalsOffset: number
  readonly insideOffset: number
  readonly pointsOffset: number
}

function align8(value: number): number {
  return (value + 7) & ~7
}

export function getSnapshotLayout(
  agentCount: number,
  pointCount: number,
): SnapshotLayout {
  if (!Number.isSafeInteger(agentCount) || agentCount <= 0) {
    throw new RangeError('Число агентов должно быть положительным целым')
  }
  if (!Number.isSafeInteger(pointCount) || pointCount < 0) {
    throw new RangeError('Число точек должно быть неотрицательным целым')
  }
  const activeOffset = 16 + agentCount * 8 * 4
  const activeBytes = Math.ceil(agentCount / 8)
  const goalsOffset = activeOffset + activeBytes
  const insideOffset = goalsOffset + agentCount * 2
  const pointsOffset = insideOffset + agentCount * 2
  const rawEnd = pointsOffset + pointCount * 12
  return {
    agentCount,
    pointCount,
    stride: align8(rawEnd),
    activeOffset,
    activeBytes,
    goalsOffset,
    insideOffset,
    pointsOffset,
  }
}

export interface SnapshotPointRecord {
  readonly occupancy: number
  readonly entryQueueLength: number
  readonly exitQueueLength: number
}

export interface SnapshotRecordInput {
  readonly kind: SnapshotKind
  readonly step: number
  readonly modelTimeMs: number
  readonly x: ArrayLike<number>
  readonly y: ArrayLike<number>
  readonly vx: ArrayLike<number>
  readonly vy: ArrayLike<number>
  readonly active: ArrayLike<number>
  readonly goalIndices: ArrayLike<number>
  readonly insideIndices: ArrayLike<number>
  readonly points: readonly SnapshotPointRecord[]
}

export interface DecodedSnapshotRecord {
  readonly kind: SnapshotKind
  readonly step: number
  readonly modelTimeMs: number
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
  readonly active: Uint8Array
  readonly goalIndices: Uint16Array
  readonly insideIndices: Uint16Array
  readonly points: readonly SnapshotPointRecord[]
}

const KIND_BY_CODE = new Map<number, SnapshotKind>(
  Object.entries(SNAPSHOT_KIND_CODES).map(([kind, code]) => [
    code,
    kind as SnapshotKind,
  ]),
)

function checkLength(value: ArrayLike<number>, expected: number, label: string): void {
  if (value.length !== expected) {
    throw new RangeError(
      `${label}: ожидалось ${expected} значений, получено ${value.length}`,
    )
  }
}

function writeFinite(
  view: DataView,
  offset: number,
  value: number | undefined,
  label: string,
): void {
  if (value === undefined || !Number.isFinite(value)) {
    throw new RangeError(`${label} должно быть конечным числом`)
  }
  view.setFloat64(offset, value, true)
}

function requireUint32Value(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`${label} должно быть целым в диапазоне uint32`)
  }
  return value
}

function requireUint16Index(value: number, label: string): number {
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_DICTIONARY_ENTRIES
  ) {
    throw new RangeError(`${label} должно быть индексом uint16`)
  }
  return value
}

export function encodeSnapshotRecord(
  layout: SnapshotLayout,
  input: SnapshotRecordInput,
): Uint8Array {
  const bytes = new Uint8Array(layout.stride)
  const view = new DataView(bytes.buffer)
  const n = layout.agentCount
  checkLength(input.x, n, 'x')
  checkLength(input.y, n, 'y')
  checkLength(input.vx, n, 'vx')
  checkLength(input.vy, n, 'vy')
  checkLength(input.active, n, 'active')
  checkLength(input.goalIndices, n, 'goalIndices')
  checkLength(input.insideIndices, n, 'insideIndices')
  if (input.points.length !== layout.pointCount) {
    throw new RangeError(
      `points: ожидалось ${layout.pointCount} состояний, получено ${input.points.length}`,
    )
  }
  writeFinite(view, 0, input.modelTimeMs, 'modelTimeMs')
  view.setUint32(8, requireUint32Value(input.step, 'step'), true)
  view.setUint8(12, SNAPSHOT_KIND_CODES[input.kind])
  view.setUint8(13, 0)
  view.setUint8(14, 0)
  view.setUint8(15, 0)

  let offset = 16
  for (let index = 0; index < n; index += 1) {
    writeFinite(view, offset, input.x[index], `x[${index}]`)
    offset += 8
  }
  for (let index = 0; index < n; index += 1) {
    writeFinite(view, offset, input.y[index], `y[${index}]`)
    offset += 8
  }
  for (let index = 0; index < n; index += 1) {
    writeFinite(view, offset, input.vx[index], `vx[${index}]`)
    offset += 8
  }
  for (let index = 0; index < n; index += 1) {
    writeFinite(view, offset, input.vy[index], `vy[${index}]`)
    offset += 8
  }
  for (let index = 0; index < n; index += 1) {
    if (input.active[index]) {
      const byte = index >> 3
      const bit = index & 7
      bytes[layout.activeOffset + byte] =
        (bytes[layout.activeOffset + byte] ?? 0) | (1 << bit)
    }
  }
  for (let index = 0; index < n; index += 1) {
    const goal = input.goalIndices[index]
    if (goal === undefined) {
      throw new RangeError(`goalIndices[${index}] отсутствует`)
    }
    if (goal !== SENTINEL_UINT16) requireUint16Index(goal, `goalIndices[${index}]`)
    view.setUint16(layout.goalsOffset + index * 2, goal, true)
    const inside = input.insideIndices[index]
    if (inside === undefined) {
      throw new RangeError(`insideIndices[${index}] отсутствует`)
    }
    if (inside !== SENTINEL_UINT16) {
      requireUint16Index(inside, `insideIndices[${index}]`)
    }
    view.setUint16(layout.insideOffset + index * 2, inside, true)
  }
  for (let index = 0; index < layout.pointCount; index += 1) {
    const point = input.points[index]
    if (!point) throw new RangeError(`points[${index}] отсутствует`)
    const base = layout.pointsOffset + index * 12
    view.setUint32(
      base,
      requireUint32Value(point.occupancy, `points[${index}].occupancy`),
      true,
    )
    view.setUint32(
      base + 4,
      requireUint32Value(
        point.entryQueueLength,
        `points[${index}].entryQueueLength`,
      ),
      true,
    )
    view.setUint32(
      base + 8,
      requireUint32Value(
        point.exitQueueLength,
        `points[${index}].exitQueueLength`,
      ),
      true,
    )
  }
  return bytes
}

export function decodeSnapshotRecord(
  layout: SnapshotLayout,
  raw: Uint8Array,
  offset: number,
): DecodedSnapshotRecord {
  if (offset < 0 || offset + layout.stride > raw.length) {
    throw new CrowdrecFormatError('INVALID_SNAPSHOT', 'Снимок выходит за границы блока')
  }
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const modelTimeMs = view.getFloat64(offset, true)
  if (!Number.isFinite(modelTimeMs)) {
    throw new CrowdrecFormatError('INVALID_SNAPSHOT', 'Некорректное модельное время снимка')
  }
  const step = view.getUint32(offset + 8, true)
  const kindCode = view.getUint8(offset + 12)
  const kind = KIND_BY_CODE.get(kindCode)
  if (!kind) {
    throw new CrowdrecFormatError('INVALID_SNAPSHOT', `Неизвестный тип снимка: ${kindCode}`)
  }
  if (
    view.getUint8(offset + 13) !== 0 ||
    view.getUint8(offset + 14) !== 0 ||
    view.getUint8(offset + 15) !== 0
  ) {
    throw new CrowdrecFormatError('INVALID_SNAPSHOT', 'Ненулевые зарезервированные байты снимка')
  }
  const n = layout.agentCount
  const x = new Float64Array(n)
  const y = new Float64Array(n)
  const vx = new Float64Array(n)
  const vy = new Float64Array(n)
  const readColumn = (columnOffset: number, target: Float64Array, label: string): void => {
    let cursor = offset + columnOffset
    for (let index = 0; index < n; index += 1) {
      const value = view.getFloat64(cursor, true)
      if (!Number.isFinite(value)) {
        throw new CrowdrecFormatError(
          'INVALID_SNAPSHOT',
          `Некорректное значение ${label}[${index}]`,
        )
      }
      target[index] = value
      cursor += 8
    }
  }
  readColumn(16, x, 'x')
  readColumn(16 + n * 8, y, 'y')
  readColumn(16 + n * 16, vx, 'vx')
  readColumn(16 + n * 24, vy, 'vy')

  const active = new Uint8Array(n)
  for (let index = 0; index < n; index += 1) {
    const byteIndex = layout.activeOffset + (index >> 3)
    const bit = index & 7
    active[index] = ((raw[offset + byteIndex] ?? 0) >> bit) & 1
  }
  const usedBitsInLastByte = n % 8
  if (usedBitsInLastByte !== 0) {
    const lastByte = raw[offset + layout.activeOffset + layout.activeBytes - 1] ?? 0
    if ((lastByte >> usedBitsInLastByte) !== 0) {
      throw new CrowdrecFormatError('INVALID_SNAPSHOT', 'Ненулевые неиспользуемые биты активности')
    }
  }

  const goalIndices = new Uint16Array(n)
  const insideIndices = new Uint16Array(n)
  for (let index = 0; index < n; index += 1) {
    goalIndices[index] = view.getUint16(offset + layout.goalsOffset + index * 2, true)
    insideIndices[index] = view.getUint16(offset + layout.insideOffset + index * 2, true)
  }
  const points: SnapshotPointRecord[] = []
  for (let index = 0; index < layout.pointCount; index += 1) {
    const base = offset + layout.pointsOffset + index * 12
    points.push({
      occupancy: view.getUint32(base, true),
      entryQueueLength: view.getUint32(base + 4, true),
      exitQueueLength: view.getUint32(base + 8, true),
    })
  }
  return {
    kind,
    step,
    modelTimeMs,
    x,
    y,
    vx,
    vy,
    active,
    goalIndices,
    insideIndices,
    points,
  }
}

export interface ParsedCrowdrecHeader {
  readonly version: CrowdrecFormatVersion
  readonly finalized: boolean
  readonly snapshotCount: number
  readonly blockCount: number
  readonly intervalSeconds: number
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly metadataOffset: number
  readonly metadataCompressedSize: number
  readonly directoryOffset: number
  readonly directorySize: number
}

function invalidHeader(message: string): CrowdrecFormatError {
  return new CrowdrecFormatError('INVALID_HEADER', message)
}

export function parseCrowdrecHeader(bytes: Uint8Array): ParsedCrowdrecHeader {
  if (bytes.length < CROWDREC_LEGACY_HEADER_SIZE) {
    throw new CrowdrecFormatError(
      'TRUNCATED',
      'Файл короче заголовка .crowdrec',
    )
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let index = 0; index < CROWDREC_MAGIC.length; index += 1) {
    if (bytes[index] !== CROWDREC_MAGIC.charCodeAt(index)) {
      throw new CrowdrecFormatError(
        'INVALID_MAGIC',
        'Файл не является записью .crowdrec',
      )
    }
  }
  const version = view.getUint16(8, true)
  if (
    version !== CROWDREC_LEGACY_FORMAT_VERSION &&
    version !== CROWDREC_FORMAT_VERSION
  ) {
    throw new CrowdrecFormatError(
      'UNSUPPORTED_VERSION',
      `Версия .crowdrec ${version} не поддерживается`,
    )
  }
  if (
    version === CROWDREC_FORMAT_VERSION &&
    bytes.length < CROWDREC_HEADER_SIZE
  ) {
    throw new CrowdrecFormatError(
      'TRUNCATED',
      'Файл короче заголовка .crowdrec',
    )
  }
  const flags = view.getUint16(10, true)
  if ((flags & ~1) !== 0) {
    throw new CrowdrecFormatError(
      'UNSUPPORTED_FLAGS',
      `Неподдерживаемые флаги записи: ${flags}`,
    )
  }
  const headerSize = view.getUint32(12, true)
  const expectedHeaderSize =
    version === CROWDREC_FORMAT_VERSION
      ? CROWDREC_HEADER_SIZE
      : CROWDREC_LEGACY_HEADER_SIZE
  if (headerSize !== expectedHeaderSize) {
    throw invalidHeader(`Неожиданный размер заголовка: ${headerSize}`)
  }
  const snapshotCount = view.getUint32(16, true)
  const blockCount = view.getUint32(20, true)
  const intervalSeconds = view.getFloat64(24, true)
  const periodStartMs = view.getFloat64(32, true)
  const periodEndMs = view.getFloat64(40, true)
  const metadataOffset = view.getUint32(48, true)
  const metadataCompressedSize = view.getUint32(52, true)
  const directoryOffset = view.getUint32(56, true)
  const directorySize = view.getUint32(60, true)

  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) {
    throw invalidHeader('Некорректный интервал записи')
  }
  if (
    !Number.isFinite(periodStartMs) ||
    !Number.isFinite(periodEndMs) ||
    periodEndMs <= periodStartMs
  ) {
    throw invalidHeader('Некорректный период записи')
  }
  if (snapshotCount === 0) {
    throw invalidHeader('Запись не содержит снимков')
  }
  if (blockCount === 0 || blockCount > snapshotCount) {
    throw invalidHeader('Некорректное число блоков')
  }
  if (metadataOffset !== headerSize) {
    throw invalidHeader('Метаданные должны следовать сразу за заголовком')
  }
  if (metadataCompressedSize === 0) {
    throw invalidHeader('Размер метаданных равен нулю')
  }
  const metadataEnd = metadataOffset + metadataCompressedSize
  if (metadataEnd > bytes.length) {
    throw new CrowdrecFormatError('TRUNCATED', 'Файл обрезан в области метаданных')
  }
  if (directorySize !== blockCount * CROWDREC_DIRECTORY_ENTRY_SIZE) {
    throw new CrowdrecFormatError(
      'INVALID_SIZES',
      'Размер каталога не соответствует числу блоков',
    )
  }
  if (directoryOffset < metadataEnd) {
    throw new CrowdrecFormatError('INVALID_SIZES', 'Каталог пересекается с метаданными')
  }
  if (directoryOffset + directorySize > bytes.length) {
    throw new CrowdrecFormatError('TRUNCATED', 'Файл обрезан в области каталога')
  }
  if (directoryOffset + directorySize !== bytes.length) {
    throw new CrowdrecFormatError(
      'INVALID_SIZES',
      'Размер файла не совпадает с каталогом',
    )
  }
  if (version === CROWDREC_FORMAT_VERSION) {
    if (view.getUint32(HEADER_RESERVED_OFFSET, true) !== 0) {
      throw invalidHeader('Ненулевые зарезервированные байты заголовка')
    }
    const storedCrc = view.getUint32(HEADER_CHECKSUM_OFFSET, true)
    const actualCrc = crc32(bytes, HEADER_CHECKSUM_COVERED_BYTES)
    if (storedCrc !== actualCrc) {
      throw invalidHeader('Контрольная сумма заголовка не совпадает')
    }
  }
  return {
    version,
    finalized: (flags & 1) !== 0,
    snapshotCount,
    blockCount,
    intervalSeconds,
    periodStartMs,
    periodEndMs,
    metadataOffset,
    metadataCompressedSize,
    directoryOffset,
    directorySize,
  }
}

export interface CrowdrecDirectoryEntry {
  readonly blockIndex: number
  readonly snapshotStart: number
  readonly snapshotCount: number
  readonly firstModelTimeMs: number
  readonly lastModelTimeMs: number
  readonly dataOffset: number
  readonly compressedSize: number
  readonly rawSize: number
}

export function parseCrowdrecDirectory(
  bytes: Uint8Array,
  header: ParsedCrowdrecHeader,
  stride: number,
  maxBlockRawBytes: number = DEFAULT_MAX_DECODED_BLOCK_BYTES,
): CrowdrecDirectoryEntry[] {
  if (stride <= 0 || !Number.isSafeInteger(stride)) {
    throw new CrowdrecFormatError('INVALID_SIZES', 'Некорректный размер снимка')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const entries: CrowdrecDirectoryEntry[] = []
  let cursorOffset = header.metadataOffset + header.metadataCompressedSize
  let expectedSnapshotStart = 0
  let previousLastTime = Number.NEGATIVE_INFINITY
  for (let blockIndex = 0; blockIndex < header.blockCount; blockIndex += 1) {
    const base = header.directoryOffset + blockIndex * CROWDREC_DIRECTORY_ENTRY_SIZE
    const snapshotStart = view.getUint32(base, true)
    const snapshotCount = view.getUint32(base + 4, true)
    const firstModelTimeMs = view.getFloat64(base + 8, true)
    const lastModelTimeMs = view.getFloat64(base + 16, true)
    const dataOffset = view.getUint32(base + 24, true)
    const compressedSize = view.getUint32(base + 28, true)
    const rawSize = view.getUint32(base + 32, true)
    if (
      snapshotCount === 0 ||
      snapshotStart !== expectedSnapshotStart ||
      snapshotStart + snapshotCount > header.snapshotCount
    ) {
      throw new CrowdrecFormatError(
        'INVALID_DIRECTORY',
        `Некорректный диапазон снимков блока ${blockIndex}`,
      )
    }
    if (
      !Number.isFinite(firstModelTimeMs) ||
      !Number.isFinite(lastModelTimeMs) ||
      firstModelTimeMs > lastModelTimeMs ||
      firstModelTimeMs < header.periodStartMs - TIME_BOUNDS_TOLERANCE_MS ||
      lastModelTimeMs > header.periodEndMs + TIME_BOUNDS_TOLERANCE_MS ||
      firstModelTimeMs < previousLastTime
    ) {
      throw new CrowdrecFormatError(
        'INVALID_DIRECTORY',
        `Некорректное модельное время блока ${blockIndex}`,
      )
    }
    if (
      compressedSize === 0 ||
      dataOffset !== cursorOffset ||
      dataOffset + compressedSize > header.directoryOffset
    ) {
      throw new CrowdrecFormatError(
        'INVALID_DIRECTORY',
        `Некорректное смещение данных блока ${blockIndex}`,
      )
    }
    if (rawSize > maxBlockRawBytes) {
      throw new CrowdrecFormatError(
        'LIMIT_EXCEEDED',
        `Блок ${blockIndex} превышает допустимый размер распаковки`,
      )
    }
    if (rawSize !== snapshotCount * stride) {
      throw new CrowdrecFormatError(
        'INVALID_SIZES',
        `Размер блока ${blockIndex} не соответствует числу снимков`,
      )
    }
    entries.push({
      blockIndex,
      snapshotStart,
      snapshotCount,
      firstModelTimeMs,
      lastModelTimeMs,
      dataOffset,
      compressedSize,
      rawSize,
    })
    cursorOffset = dataOffset + compressedSize
    expectedSnapshotStart += snapshotCount
    previousLastTime = lastModelTimeMs
  }
  if (expectedSnapshotStart !== header.snapshotCount) {
    throw new CrowdrecFormatError(
      'INVALID_DIRECTORY',
      'Каталог не покрывает все снимки записи',
    )
  }
  if (cursorOffset !== header.directoryOffset) {
    throw new CrowdrecFormatError(
      'INVALID_DIRECTORY',
      'Область блоков не примыкает к каталогу',
    )
  }
  return entries
}

export interface CrowdrecBuildBlock {
  readonly snapshotStart: number
  readonly snapshotCount: number
  readonly firstModelTimeMs: number
  readonly lastModelTimeMs: number
  readonly rawSize: number
  readonly compressed: Uint8Array
}

export interface CrowdrecBuildInput {
  readonly finalized: boolean
  readonly intervalSeconds: number
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly metadataCompressed: Uint8Array
  readonly blocks: readonly CrowdrecBuildBlock[]
}

export function buildCrowdrecBytes(input: CrowdrecBuildInput): Uint8Array {
  if (input.blocks.length === 0) {
    throw new RangeError('Запись не содержит блоков снимков')
  }
  if (!Number.isFinite(input.intervalSeconds) || input.intervalSeconds <= 0) {
    throw new RangeError('Некорректный интервал записи')
  }
  let snapshotCount = 0
  let totalBlocksSize = 0
  for (const block of input.blocks) {
    if (block.snapshotCount <= 0) {
      throw new RangeError('Блок записи не может быть пустым')
    }
    if (block.snapshotStart !== snapshotCount) {
      throw new RangeError('Блоки записи должны идти подряд')
    }
    snapshotCount += block.snapshotCount
    totalBlocksSize += block.compressed.length
  }
  const metadataOffset = CROWDREC_HEADER_SIZE
  const metadataCompressedSize = input.metadataCompressed.length
  const blocksOffset = metadataOffset + metadataCompressedSize
  const directoryOffset = blocksOffset + totalBlocksSize
  const directorySize =
    input.blocks.length * CROWDREC_DIRECTORY_ENTRY_SIZE
  const totalSize = directoryOffset + directorySize
  if (!Number.isSafeInteger(totalSize) || totalSize > 0xffffffff) {
    throw new RangeError('Файл записи превышает предел 4 ГБ')
  }
  const bytes = new Uint8Array(totalSize)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < CROWDREC_MAGIC.length; index += 1) {
    bytes[index] = CROWDREC_MAGIC.charCodeAt(index)
  }
  view.setUint16(8, CROWDREC_FORMAT_VERSION, true)
  view.setUint16(10, input.finalized ? 1 : 0, true)
  view.setUint32(12, CROWDREC_HEADER_SIZE, true)
  view.setUint32(16, snapshotCount, true)
  view.setUint32(20, input.blocks.length, true)
  view.setFloat64(24, input.intervalSeconds, true)
  view.setFloat64(32, input.periodStartMs, true)
  view.setFloat64(40, input.periodEndMs, true)
  view.setUint32(48, metadataOffset, true)
  view.setUint32(52, metadataCompressedSize, true)
  view.setUint32(56, directoryOffset, true)
  view.setUint32(60, directorySize, true)
  view.setUint32(HEADER_RESERVED_OFFSET, 0, true)
  view.setUint32(HEADER_CHECKSUM_OFFSET, 0, true)
  view.setUint32(
    HEADER_CHECKSUM_OFFSET,
    crc32(bytes, HEADER_CHECKSUM_COVERED_BYTES),
    true,
  )

  bytes.set(input.metadataCompressed, metadataOffset)
  let cursor = blocksOffset
  for (let blockIndex = 0; blockIndex < input.blocks.length; blockIndex += 1) {
    const block = input.blocks[blockIndex]!
    const directoryBase =
      directoryOffset + blockIndex * CROWDREC_DIRECTORY_ENTRY_SIZE
    view.setUint32(directoryBase, block.snapshotStart, true)
    view.setUint32(directoryBase + 4, block.snapshotCount, true)
    view.setFloat64(directoryBase + 8, block.firstModelTimeMs, true)
    view.setFloat64(directoryBase + 16, block.lastModelTimeMs, true)
    view.setUint32(directoryBase + 24, cursor, true)
    view.setUint32(directoryBase + 28, block.compressed.length, true)
    view.setUint32(directoryBase + 32, block.rawSize, true)
    bytes.set(block.compressed, cursor)
    cursor += block.compressed.length
  }
  return bytes
}

export function pointStateFromRecord(
  map: MapEntity,
  pointId: string,
  snapshot: { occupancy: number; entryQueueLength: number; exitQueueLength: number },
): PointLoadState {
  const point = map.points.find((candidate) => candidate.id === pointId)
  if (!point) {
    throw new CrowdrecFormatError('INVALID_SNAPSHOT', `Точка «${pointId}» отсутствует на карте`)
  }
  if (snapshot.occupancy > point.room.capacity) {
    throw new CrowdrecFormatError(
      'INVALID_SNAPSHOT',
      `Занятость помещения «${pointId}» превышает вместимость`,
    )
  }
  return {
    pointId: point.id,
    name: point.name,
    position: { x: point.position.x, y: point.position.y },
    capacity: point.room.capacity,
    throughput: point.room.throughput,
    occupancy: snapshot.occupancy,
    freeCapacity: point.room.capacity - snapshot.occupancy,
    entryQueueLength: snapshot.entryQueueLength,
    exitQueueLength: snapshot.exitQueueLength,
  }
}


