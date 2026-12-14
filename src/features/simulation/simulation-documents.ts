import type { SimulationLaunchSnapshot } from '@/engine/core'
import type { SnapshotMessage } from '@/engine/worker'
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

export function simulationSetupFileName(scheduleId: string): string {
  const safe = scheduleId.replace(/[^A-Za-z0-9_-]/g, '_')
  return `simulation-setup-${safe}.json`
}

export interface SimulationSetupDocument {
  readonly kind: 'simulation-setup'
  readonly version: 1
  readonly data: {
    readonly map: MapEntity
    readonly schedule: ScheduleEntity
    readonly groups: readonly GroupEntity[]
    readonly period: SimulationLaunchSnapshot['period']
    readonly appliedSettings: SimulationLaunchSnapshot['appliedSettings']
    readonly renderEnabled: boolean
    readonly modelTimeMs: number | null
    readonly step: number | null
  }
}

export function createSimulationSetupDocument(
  session: SimulationLaunchSnapshot,
  snapshot: SnapshotMessage | null,
): { document: SimulationSetupDocument; json: string; fileName: string } {
  const document: SimulationSetupDocument = {
    kind: 'simulation-setup',
    version: 1,
    data: {
      map: session.map,
      schedule: session.schedule,
      groups: session.groups,
      period: session.period,
      appliedSettings: session.appliedSettings,
      renderEnabled: session.renderEnabled,
      modelTimeMs: snapshot?.modelTimeMs ?? null,
      step: snapshot?.step ?? null,
    },
  }
  return {
    document,
    json: JSON.stringify(document, null, 2),
    fileName: simulationSetupFileName(session.schedule.id),
  }
}

export function saveSimulationSetup(
  session: SimulationLaunchSnapshot,
  snapshot: SnapshotMessage | null,
): string {
  const { json, fileName } = createSimulationSetupDocument(session, snapshot)
  triggerJsonDownload(fileName, json)
  return fileName
}

function sanitizeFileNamePart(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9_-]/g, '_')
  return safe.length > 0 ? safe : 'simulation'
}

export function simulationAnalyticsFileName(scheduleId: string): string {
  return `analytics-${sanitizeFileNamePart(scheduleId)}.json`
}

export function downloadAnalyticsJson(fileName: string, json: string): void {
  triggerJsonDownload(fileName, json)
}
