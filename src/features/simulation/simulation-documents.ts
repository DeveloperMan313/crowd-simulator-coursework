import { triggerJsonDownload } from '@/features/group-editor/group-document-adapter'
import { parseMapImportJson } from '@/features/map-editor-ui/map-document-adapter'
import { parseScheduleImportJson } from '@/features/schedule-editor/schedule-document-adapter'
import type { ExchangeDocument } from '@/models/documents'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'
import { getDatabase } from '@/storage/db'
import {
  LocalRepository,
  type ImportConflictReason,
  type StorageDiagnostic,
} from '@/storage/repository'

export function createDefaultSimulationRepository(): LocalRepository {
  return new LocalRepository(getDatabase())
}

export interface StoredSimulationData {
  maps: MapEntity[]
  schedules: ScheduleEntity[]
  groups: GroupEntity[]
  diagnostics: StorageDiagnostic[]
}

export async function loadSimulationData(
  repository: LocalRepository,
): Promise<StoredSimulationData> {
  const [mapsResult, schedulesResult, groupsResult] = await Promise.all([
    repository.readMaps(),
    repository.readSchedules(),
    repository.readGroups(),
  ])
  const diagnostics: StorageDiagnostic[] = []
  if (!mapsResult.ok) diagnostics.push(...mapsResult.diagnostics)
  if (!schedulesResult.ok) diagnostics.push(...schedulesResult.diagnostics)
  if (!groupsResult.ok) diagnostics.push(...groupsResult.diagnostics)
  return {
    maps: mapsResult.entities,
    schedules: schedulesResult.entities,
    groups: groupsResult.entities,
    diagnostics,
  }
}

export type SimulationImportParseResult =
  | { ok: true; document: ExchangeDocument }
  | { ok: false; message: string; issues?: readonly { path: string; message: string }[] }

export function parseSimulationImportJson(
  kind: 'map' | 'schedule',
  json: string,
): SimulationImportParseResult {
  if (kind === 'map') {
    const parsed = parseMapImportJson(json)
    if (!parsed.ok) {
      return {
        ok: false,
        message: parsed.message,
        ...(parsed.issues ? { issues: parsed.issues } : {}),
      }
    }
    return { ok: true, document: parsed.document }
  }
  const parsed = parseScheduleImportJson(json)
  if (!parsed.ok) {
    return {
      ok: false,
      message: parsed.message,
      ...(parsed.issues ? { issues: parsed.issues } : {}),
    }
  }
  return { ok: true, document: parsed.document }
}

export function conflictReasonMessage(reason: ImportConflictReason): string {
  switch (reason) {
    case 'exists':
      return 'Запись с таким ID уже есть в локальном хранилище. Подтвердите замену именно актуального снимка.'
    case 'changed':
      return 'Сохранённая запись изменилась после показа конфликта — требуется новое подтверждение актуального снимка.'
    case 'deleted':
      return 'Сохранённая запись была удалена после показа конфликта — подтвердите импорт заново.'
  }
}

export function importDocumentLabel(document: ExchangeDocument): string {
  if (document.kind === 'map') {
    return `Карта «${document.data.name}» · ${document.data.id}`
  }
  if (document.kind === 'schedule') {
    return `Расписание «${document.data.name}» · ${document.data.id}`
  }
  if (document.kind === 'group') {
    return `Группа «${document.data.name}» · ${document.data.id}`
  }
  return `Аналитика «${document.data.name}» · ${document.data.id}`
}

export function existingDocumentLabel(
  existing: { readonly name?: string; readonly id: string } | null,
): string {
  if (!existing) return 'запись отсутствует'
  return existing.name ? `${existing.name} · ${existing.id}` : existing.id
}

function sanitizeFileNamePart(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9_-]/g, '_')
  return safe.length > 0 ? safe : 'simulation'
}

export function simulationRecordingFileName(scheduleId: string): string {
  return `recording-${sanitizeFileNamePart(scheduleId)}.crowdrec`
}

export function simulationAnalyticsFileName(scheduleId: string): string {
  return `analytics-${sanitizeFileNamePart(scheduleId)}.json`
}

export function simulationResearchFileName(scheduleId: string): string {
  return `trips-${sanitizeFileNamePart(scheduleId)}.csv`
}

/** Реальное скачивание бинарного файла через Blob/objectURL. */
export function downloadBinaryFile(
  fileName: string,
  bytes: ArrayBuffer,
  mimeType: string,
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    throw new Error('Скачивание файла недоступно в текущем окружении')
  }
  const blob = new Blob([bytes], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function downloadRecordingFile(
  fileName: string,
  bytes: ArrayBuffer,
): void {
  downloadBinaryFile(fileName, bytes, 'application/octet-stream')
}

export function downloadAnalyticsJson(fileName: string, json: string): void {
  triggerJsonDownload(fileName, json)
}
