import {
  createMapDocument,
  formatZodIssues,
  parseExchangeDocument,
  serializeExchangeDocument,
  type ExchangeDocumentMap,
  type FormatIssue,
} from '@/models/documents'
import { MapSchema, type MapEntity } from '@/models/map'
import { getDatabase } from '@/storage/db'
import {
  LocalRepository,
  type ReadListResult,
  type StorageDiagnostic,
} from '@/storage/repository'

export function createDefaultMapRepository(): LocalRepository {
  return new LocalRepository(getDatabase())
}

export interface NewMapInput {
  id?: string
  name: string
  width: number
  height: number
}

export type NewMapResult =
  | { ok: true; map: MapEntity }
  | { ok: false; issues: FormatIssue[] }

export function generateMapId(existingIds: Iterable<string> = []): string {
  const existing = new Set(existingIds)
  const suffix = (): string => {
    const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
      return cryptoApi.randomUUID()
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
  let candidate = `map-${suffix()}`
  while (existing.has(candidate)) {
    candidate = `map-${suffix()}`
  }
  return candidate
}

export function createNewMapEntity(
  input: NewMapInput,
  existingIds: Iterable<string> = [],
): NewMapResult {
  const parsed = MapSchema.safeParse({
    id: input.id ?? generateMapId(existingIds),
    name: input.name,
    bounds: { x: 0, y: 0, width: input.width, height: input.height },
    obstacles: [],
    points: [],
  })
  if (!parsed.success) {
    return { ok: false, issues: formatZodIssues(parsed.error) }
  }
  return { ok: true, map: parsed.data }
}

export type MapImportParseResult =
  | { ok: true; document: ExchangeDocumentMap }
  | { ok: false; message: string; issues?: FormatIssue[] }

/** Разбирает JSON и отклоняет чужие типы документов до записи в хранилище. */
export function parseMapImportJson(json: string): MapImportParseResult {
  const parsed = parseExchangeDocument(json)
  if (!parsed.ok) {
    return {
      ok: false,
      message: parsed.error.message,
      ...(parsed.error.issues ? { issues: parsed.error.issues } : {}),
    }
  }
  if (parsed.document.kind !== 'map') {
    return {
      ok: false,
      message: `Ожидается JSON карты (kind: "map"), получен документ типа "${parsed.document.kind}"`,
    }
  }
  return { ok: true, document: parsed.document }
}

export type MapDocumentExport =
  | { ok: true; json: string; fileName: string }
  | { ok: false; issues: FormatIssue[] }

export function mapDocumentFileName(mapId: string): string {
  const safe = mapId.replace(/[^A-Za-z0-9_-]/g, '_')
  return `map-${safe}.json`
}

export function formatMapDocument(map: MapEntity): MapDocumentExport {
  const parsed = MapSchema.safeParse(map)
  if (!parsed.success) {
    return { ok: false, issues: formatZodIssues(parsed.error) }
  }
  const document = createMapDocument(parsed.data)
  return {
    ok: true,
    json: serializeExchangeDocument(document),
    fileName: mapDocumentFileName(parsed.data.id),
  }
}

export function triggerJsonDownload(fileName: string, json: string): void {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Скачивание файла недоступно в текущем окружении')
  }
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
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

export interface StoredMapsSnapshot {
  maps: MapEntity[]
  diagnostics: StorageDiagnostic[]
}

export function readStoredMapsSnapshot(
  result: ReadListResult<MapEntity>,
): StoredMapsSnapshot {
  if (result.ok) {
    return { maps: result.entities, diagnostics: [] }
  }
  return { maps: result.entities, diagnostics: result.diagnostics }
}

export async function loadStoredMaps(repository: LocalRepository): Promise<StoredMapsSnapshot> {
  return readStoredMapsSnapshot(await repository.readMaps())
}
