import {
  createGroupDocument,
  formatZodIssues,
  parseExchangeDocument,
  serializeExchangeDocument,
  type ExchangeDocumentGroup,
  type FormatIssue,
} from '@/models/documents'
import { GroupSchema, type GroupEntity } from '@/models/group'
import { getDatabase } from '@/storage/db'
import {
  LocalRepository,
  type ReadListResult,
  type StorageDiagnostic,
} from '@/storage/repository'

export function createDefaultGroupRepository(): LocalRepository {
  return new LocalRepository(getDatabase())
}

export interface NewGroupInput {
  id?: string
  name: string
}

export type NewGroupResult =
  | { ok: true; group: GroupEntity }
  | { ok: false; issues: FormatIssue[] }

export function generateGroupId(existingIds: Iterable<string> = []): string {
  const existing = new Set(existingIds)
  const suffix = (): string => {
    const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
      return cryptoApi.randomUUID()
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
  let candidate = `group-${suffix()}`
  while (existing.has(candidate)) {
    candidate = `group-${suffix()}`
  }
  return candidate
}

export function createNewGroupEntity(
  input: NewGroupInput,
  existingIds: Iterable<string> = [],
): NewGroupResult {
  const parsed = GroupSchema.safeParse({
    id: input.id ?? generateGroupId(existingIds),
    name: input.name,
    members: [],
  })
  if (!parsed.success) {
    return { ok: false, issues: formatZodIssues(parsed.error) }
  }
  return { ok: true, group: parsed.data }
}

export type GroupImportParseResult =
  | { ok: true; document: ExchangeDocumentGroup }
  | { ok: false; message: string; issues?: FormatIssue[] }

/** Разбирает JSON и отклоняет чужие типы документов до записи в хранилище. */
export function parseGroupImportJson(json: string): GroupImportParseResult {
  const parsed = parseExchangeDocument(json)
  if (!parsed.ok) {
    return {
      ok: false,
      message: parsed.error.message,
      ...(parsed.error.issues ? { issues: parsed.error.issues } : {}),
    }
  }
  if (parsed.document.kind !== 'group') {
    return {
      ok: false,
      message: `Ожидается JSON группы (kind: "group"), получен документ типа "${parsed.document.kind}"`,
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
        const codePoint = 0x10000 + ((codeUnit - 0xd800) << 10) + (next - 0xdc00)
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

export type GroupDocumentExport =
  | { ok: true; json: string; fileName: string }
  | { ok: false; issues: FormatIssue[] }

export function groupDocumentFileName(groupId: string): string {
  return `group-${encodeFileNamePart(groupId)}.json`
}

export function formatGroupDocument(group: GroupEntity): GroupDocumentExport {
  const parsed = GroupSchema.safeParse(group)
  if (!parsed.success) {
    return { ok: false, issues: formatZodIssues(parsed.error) }
  }
  const document = createGroupDocument(parsed.data)
  return {
    ok: true,
    json: serializeExchangeDocument(document),
    fileName: groupDocumentFileName(parsed.data.id),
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

export interface StoredGroupsSnapshot {
  groups: GroupEntity[]
  diagnostics: StorageDiagnostic[]
}

export function readStoredGroupsSnapshot(
  result: ReadListResult<GroupEntity>,
): StoredGroupsSnapshot {
  if (result.ok) {
    return { groups: result.entities, diagnostics: [] }
  }
  return { groups: result.entities, diagnostics: result.diagnostics }
}

export async function loadStoredGroups(
  repository: LocalRepository,
): Promise<StoredGroupsSnapshot> {
  return readStoredGroupsSnapshot(await repository.readGroups())
}
