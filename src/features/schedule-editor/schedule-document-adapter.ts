import { triggerJsonDownload } from '@/features/group-editor/group-document-adapter'
import {
  createScheduleDocument,
  formatZodIssues,
  parseExchangeDocument,
  serializeExchangeDocument,
  type ExchangeDocumentSchedule,
  type FormatIssue,
} from '@/models/documents'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import { ScheduleSchema, type ExperimentPeriod, type ScheduleEntity } from '@/models/schedule'
import { formatLocalDateTime, parseLocalDateTime } from '@/models/time'
import { getDatabase } from '@/storage/db'
import {
  LocalRepository,
  type StorageDiagnostic,
} from '@/storage/repository'

export { triggerJsonDownload }

const MS_PER_DAY = 24 * 60 * 60 * 1000

export function createDefaultScheduleRepository(): LocalRepository {
  return new LocalRepository(getDatabase())
}

function generateRandomSuffix(): string {
  const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function generateScheduleId(existingIds: Iterable<string> = []): string {
  const existing = new Set(existingIds)
  let candidate = `schedule-${generateRandomSuffix()}`
  while (existing.has(candidate)) {
    candidate = `schedule-${generateRandomSuffix()}`
  }
  return candidate
}

export function generateScheduleRecordId(
  existingIds: Iterable<string> = [],
): string {
  const existing = new Set(existingIds)
  let candidate = `record-${generateRandomSuffix()}`
  while (existing.has(candidate)) {
    candidate = `record-${generateRandomSuffix()}`
  }
  return candidate
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function formatLocalDateFromDate(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

function formatLocalTimeFromDate(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** Автоподстановка периода: текущие локальные сутки от текущей минуты. */
export function defaultExperimentPeriod(now: Date = new Date()): ExperimentPeriod {
  const start = `${formatLocalDateFromDate(now)}T${formatLocalTimeFromDate(now)}`
  const end = formatLocalDateTime(parseLocalDateTime(start) + MS_PER_DAY)
  return { start, end }
}

export interface NewScheduleInput {
  id?: string
  name: string
  mapId: string
  experiment?: ExperimentPeriod
}

export type NewScheduleResult =
  | { ok: true; schedule: ScheduleEntity }
  | { ok: false; issues: FormatIssue[] }

export function createNewScheduleEntity(
  input: NewScheduleInput,
  existingIds: Iterable<string> = [],
): NewScheduleResult {
  const parsed = ScheduleSchema.safeParse({
    id: input.id ?? generateScheduleId(existingIds),
    name: input.name,
    mapId: input.mapId,
    experiment: input.experiment ?? defaultExperimentPeriod(),
    groupBindings: [],
    records: [],
  })
  if (!parsed.success) {
    return { ok: false, issues: formatZodIssues(parsed.error) }
  }
  return { ok: true, schedule: parsed.data }
}

export type ScheduleImportParseResult =
  | { ok: true; document: ExchangeDocumentSchedule }
  | { ok: false; message: string; issues?: FormatIssue[] }

/** Разбирает JSON и отклоняет чужие типы документов до записи в хранилище. */
export function parseScheduleImportJson(json: string): ScheduleImportParseResult {
  const parsed = parseExchangeDocument(json)
  if (!parsed.ok) {
    return {
      ok: false,
      message: parsed.error.message,
      ...(parsed.error.issues ? { issues: parsed.error.issues } : {}),
    }
  }
  if (parsed.document.kind !== 'schedule') {
    return {
      ok: false,
      message: `Ожидается JSON расписания (kind: "schedule"), получен документ типа "${parsed.document.kind}"`,
    }
  }
  return { ok: true, document: parsed.document }
}

function encodeLoneSurrogate(codeUnit: number): string {
  return `~u${codeUnit.toString(16).toUpperCase().padStart(4, '0')}`
}

function encodeUtf8CodePoint(codePoint: number): string {
  const bytes: number[] = []
  if (codePoint <= 0x7f) {
    bytes.push(codePoint)
  } else if (codePoint <= 0x7ff) {
    bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f))
  } else if (codePoint <= 0xffff) {
    bytes.push(
      0xe0 | (codePoint >> 12),
      0x80 | ((codePoint >> 6) & 0x3f),
      0x80 | (codePoint & 0x3f),
    )
  } else {
    bytes.push(
      0xf0 | (codePoint >> 18),
      0x80 | ((codePoint >> 12) & 0x3f),
      0x80 | ((codePoint >> 6) & 0x3f),
      0x80 | (codePoint & 0x3f),
    )
  }
  return bytes
    .map((byte) => `~${byte.toString(16).toUpperCase().padStart(2, '0')}`)
    .join('')
}

function encodeFileNamePart(value: string): string {
  let result = ''
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index)
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        const codePoint =
          0x10000 + ((codeUnit - 0xd800) << 10) + (next - 0xdc00)
        result += encodeUtf8CodePoint(codePoint)
        index += 1
      } else {
        result += encodeLoneSurrogate(codeUnit)
      }
      continue
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      result += encodeLoneSurrogate(codeUnit)
      continue
    }
    if (codeUnit < 0x80) {
      const char = String.fromCharCode(codeUnit)
      if (/[A-Za-z0-9_-]/.test(char)) {
        result += char
      } else {
        result += `~${codeUnit.toString(16).toUpperCase().padStart(2, '0')}`
      }
      continue
    }
    result += encodeUtf8CodePoint(codeUnit)
  }
  return result
}

export function scheduleDocumentFileName(scheduleId: string): string {
  return `schedule-${encodeFileNamePart(scheduleId)}.json`
}

export type ScheduleDocumentExport =
  | { ok: true; json: string; fileName: string }
  | { ok: false; issues: FormatIssue[] }

export function formatScheduleDocument(
  schedule: ScheduleEntity,
): ScheduleDocumentExport {
  const parsed = ScheduleSchema.safeParse(schedule)
  if (!parsed.success) {
    return { ok: false, issues: formatZodIssues(parsed.error) }
  }
  const document = createScheduleDocument(parsed.data)
  return {
    ok: true,
    json: serializeExchangeDocument(document),
    fileName: scheduleDocumentFileName(parsed.data.id),
  }
}

export interface StoredScheduleData {
  schedules: ScheduleEntity[]
  maps: MapEntity[]
  groups: GroupEntity[]
  diagnostics: StorageDiagnostic[]
}

export async function loadStoredScheduleData(
  repository: LocalRepository,
): Promise<StoredScheduleData> {
  const [schedulesResult, mapsResult, groupsResult] = await Promise.all([
    repository.readSchedules(),
    repository.readMaps(),
    repository.readGroups(),
  ])

  const diagnostics: StorageDiagnostic[] = []
  if (!schedulesResult.ok) diagnostics.push(...schedulesResult.diagnostics)
  if (!mapsResult.ok) diagnostics.push(...mapsResult.diagnostics)
  if (!groupsResult.ok) diagnostics.push(...groupsResult.diagnostics)

  return {
    schedules: schedulesResult.entities,
    maps: mapsResult.entities,
    groups: groupsResult.entities,
    diagnostics,
  }
}
