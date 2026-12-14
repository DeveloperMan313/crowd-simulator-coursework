import type { ZodType } from 'zod'
import type { Table } from 'dexie'
import { validateMapGeometry } from '@/engine/geometry'
import {
  AnalyticsSchema,
  type AnalyticsEntity,
} from '@/models/analytics'
import type { Diagnostic } from '@/models/diagnostics'
import {
  createAnalyticsDocument,
  createGroupDocument,
  createMapDocument,
  createScheduleDocument,
  formatZodIssues,
  parseExchangeDocument,
  serializeExchangeDocument,
  type DocumentKind,
  type ExchangeDocument,
  type ExchangeFormatError,
  type FormatIssue,
} from '@/models/documents'
import { GroupSchema, type GroupEntity } from '@/models/group'
import { MapSchema, type MapEntity } from '@/models/map'
import { ScheduleSchema, type ScheduleEntity } from '@/models/schedule'
import {
  validateGroupMembership,
  validateMapContext,
  validateScheduleContext,
} from '@/models/validation'
import type { CrowdSimulatorDatabase } from './db'

export type StoredEntity = MapEntity | GroupEntity | ScheduleEntity | AnalyticsEntity

export type StorageTableName = 'maps' | 'groups' | 'schedules' | 'analytics'

export interface StorageDiagnostic {
  code: 'CORRUPTED_RECORD'
  table: StorageTableName
  recordId?: string
  message: string
  issues: FormatIssue[]
}

export class StorageCorruptionError extends Error {
  readonly diagnostics: StorageDiagnostic[]

  constructor(diagnostics: StorageDiagnostic[]) {
    const details = diagnostics.map((diagnostic) => diagnostic.message).join('; ')
    super(`Обнаружены повреждённые записи локального хранилища: ${details}`)
    this.name = 'StorageCorruptionError'
    this.diagnostics = diagnostics
  }
}

export interface GroupMembershipConflict {
  agentId: string
  memberIndex: number
  groupId: string
  groupName: string
}

interface GroupMembershipCheck {
  conflicts: GroupMembershipConflict[]
  diagnostics: Diagnostic[]
}

function membershipConflictMessage(
  prefix: string,
  conflicts: readonly GroupMembershipConflict[],
): string {
  const first = conflicts[0]!
  const base = `${prefix}: агент ${first.agentId} уже принадлежит группе «${first.groupName}» (${first.groupId})`
  return conflicts.length > 1 ? `${base}; ещё конфликтов: ${conflicts.length - 1}` : base
}

function membershipConflictIssues(conflicts: readonly GroupMembershipConflict[]): FormatIssue[] {
  return conflicts.map((conflict) => ({
    path: `members.${conflict.memberIndex}.id`,
    message: `Агент ${conflict.agentId} уже принадлежит группе «${conflict.groupName}» (${conflict.groupId})`,
  }))
}

export class GroupMembershipConflictError extends Error {
  readonly code = 'DUPLICATE_AGENT_ID'
  readonly conflicts: GroupMembershipConflict[]
  readonly diagnostics: Diagnostic[]

  constructor(check: GroupMembershipCheck) {
    super(membershipConflictMessage('Группа не сохранена', check.conflicts))
    this.name = 'GroupMembershipConflictError'
    this.conflicts = check.conflicts
    this.diagnostics = check.diagnostics
  }
}

function findGroupMembershipConflicts(
  group: GroupEntity,
  storedGroups: readonly GroupEntity[],
): GroupMembershipCheck {
  const owners = new Map<string, { groupId: string; groupName: string }>()
  for (const stored of storedGroups) {
    if (stored.id === group.id) continue
    for (const member of stored.members) {
      if (!owners.has(member.id)) {
        owners.set(member.id, { groupId: stored.id, groupName: stored.name })
      }
    }
  }

  const conflicts: GroupMembershipConflict[] = []
  const diagnostics: Diagnostic[] = []
  const seen = new Set<string>()
  group.members.forEach((member, memberIndex) => {
    if (seen.has(member.id)) return
    seen.add(member.id)
    const owner = owners.get(member.id)
    if (!owner) return
    conflicts.push({
      agentId: member.id,
      memberIndex,
      groupId: owner.groupId,
      groupName: owner.groupName,
    })
    diagnostics.push({
      code: 'DUPLICATE_AGENT_ID',
      severity: 'error',
      message: `Агент ${member.id} уже принадлежит группе «${owner.groupName}» (${owner.groupId})`,
      entityKind: 'group',
      entityId: group.id,
      field: `members.${memberIndex}.id`,
      referenceId: member.id,
      details: {
        agentId: member.id,
        groupId: owner.groupId,
        groupName: owner.groupName,
        targetGroupId: group.id,
        groupIds: [owner.groupId, group.id],
      },
    })
  })

  return { conflicts, diagnostics }
}

export type ReadResult<T> =
  | { ok: true; entity: T | undefined }
  | { ok: false; diagnostics: StorageDiagnostic[] }

export type ReadListResult<T> =
  | { ok: true; entities: T[] }
  | { ok: false; entities: T[]; diagnostics: StorageDiagnostic[] }

export type ImportOptions =
  | {
      /** Без явного решения при совпадении ID импорт не пишет данные. */
      conflict?: undefined
      expectedExisting?: undefined
    }
  | {
      conflict: 'cancel'
      expectedExisting?: undefined
    }
  | {
      conflict: 'replace'
      /**
       * Снимок существующей записи, который был показан пользователю при решении
       * о замене. Явный null означает подтверждённое отсутствие записи после удаления.
       */
      expectedExisting: StoredEntity | null
    }

export type ImportConflictReason = 'exists' | 'changed' | 'deleted'

export interface ImportSuccess {
  status: 'imported'
  document: ExchangeDocument
  entity: StoredEntity
  diagnostics: Diagnostic[]
}

export interface ImportConflict {
  status: 'conflict'
  document: ExchangeDocument
  kind: DocumentKind
  id: string
  existing: StoredEntity | null
  reason: ImportConflictReason
}

export interface ImportCancelled {
  status: 'cancelled'
  document: ExchangeDocument
  kind: DocumentKind
  id: string
}

export interface ImportRejected {
  status: 'rejected'
  error: ExchangeFormatError
}

export type ImportResult =
  | ImportSuccess
  | ImportConflict
  | ImportCancelled
  | ImportRejected

export interface ExportFile {
  kind: 'map' | 'group' | 'schedule'
  id: string
  fileName: string
  json: string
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

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`
}

function snapshotsEqual(left: unknown, right: unknown): boolean {
  return stableStringify(left) === stableStringify(right)
}

function rawRecordId(raw: unknown): string | undefined {
  if (typeof raw === 'object' && raw !== null && 'id' in raw) {
    const id = (raw as { id?: unknown }).id
    if (typeof id === 'string') return id
  }
  return undefined
}

function parseStoredRecord<T extends { id: string }>(
  table: StorageTableName,
  schema: ZodType<T>,
  raw: unknown,
  expectedId?: string,
): { ok: true; entity: T } | { ok: false; diagnostic: StorageDiagnostic } {
  const recordId = expectedId ?? rawRecordId(raw)

  let parsed: ReturnType<ZodType<T>['safeParse']>
  try {
    parsed = schema.safeParse(raw)
  } catch (error) {
    return {
      ok: false,
      diagnostic: {
        code: 'CORRUPTED_RECORD',
        table,
        recordId,
        message: `Запись ${table}${recordId ? ` (${recordId})` : ''} не удалось проверить: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
        issues: [
          {
            path: '',
            message: error instanceof Error ? error.message : 'неизвестная ошибка',
          },
        ],
      },
    }
  }

  if (!parsed.success) {
    const issues = formatZodIssues(parsed.error)
    return {
      ok: false,
      diagnostic: {
        code: 'CORRUPTED_RECORD',
        table,
        recordId,
        message: `Повреждённая запись ${table}${recordId ? ` (${recordId})` : ''}: ${issues
          .map((issue) => `${issue.path || '<корень>'}: ${issue.message}`)
          .join('; ')}`,
        issues,
      },
    }
  }

  if (expectedId !== undefined && parsed.data.id !== expectedId) {
    const issue = {
      path: 'id',
      message: `Идентификатор записи ${parsed.data.id} не совпадает с ключом ${expectedId}`,
    }
    return {
      ok: false,
      diagnostic: {
        code: 'CORRUPTED_RECORD',
        table,
        recordId,
        message: `Повреждённая запись ${table} (${expectedId}): ${issue.message}`,
        issues: [issue],
      },
    }
  }

  return { ok: true, entity: parsed.data }
}

export class LocalRepository {
  constructor(readonly db: CrowdSimulatorDatabase) {}

  private async readOne<T extends { id: string }>(
    tableName: StorageTableName,
    schema: ZodType<T>,
    id: string,
  ): Promise<ReadResult<T>> {
    const raw: unknown = await this.db.table(tableName).get(id)
    if (raw === undefined) return { ok: true, entity: undefined }
    const parsed = parseStoredRecord(tableName, schema, raw, id)
    if (!parsed.ok) return { ok: false, diagnostics: [parsed.diagnostic] }
    return { ok: true, entity: parsed.entity }
  }

  private async readAll<T extends { id: string }>(
    tableName: StorageTableName,
    schema: ZodType<T>,
    excludeId?: string,
  ): Promise<ReadListResult<T>> {
    const table = this.db.table(tableName)
    let rawItems: unknown[]
    if (excludeId === undefined) {
      rawItems = await table.toArray()
    } else {
      const keys = await table.toCollection().primaryKeys()
      const remainingKeys = keys.filter((key) => key !== excludeId)
      rawItems = remainingKeys.length > 0 ? await table.bulkGet(remainingKeys) : []
    }
    const entities: T[] = []
    const diagnostics: StorageDiagnostic[] = []
    for (const raw of rawItems) {
      if (raw === undefined) continue
      const parsed = parseStoredRecord(tableName, schema, raw)
      if (parsed.ok) entities.push(parsed.entity)
      else diagnostics.push(parsed.diagnostic)
    }
    if (diagnostics.length > 0) {
      return { ok: false, entities, diagnostics }
    }
    return { ok: true, entities }
  }

  async readMap(id: string): Promise<ReadResult<MapEntity>> {
    return this.readOne('maps', MapSchema, id)
  }

  async readMaps(): Promise<ReadListResult<MapEntity>> {
    return this.readAll('maps', MapSchema)
  }

  async listMaps(): Promise<MapEntity[]> {
    const result = await this.readMaps()
    if (!result.ok) throw new StorageCorruptionError(result.diagnostics)
    return result.entities
  }

  async getMap(id: string): Promise<MapEntity | undefined> {
    const result = await this.readMap(id)
    if (!result.ok) throw new StorageCorruptionError(result.diagnostics)
    return result.entity
  }

  async saveMap(map: MapEntity): Promise<MapEntity> {
    const parsed = MapSchema.parse(map)
    const geometry = validateMapGeometry(parsed)
    if (!geometry.valid) {
      throw new Error(
        `Карта не прошла геометрическую проверку: ${geometry.issues
          .map((issue) => `${issue.field}: ${issue.message}`)
          .join('; ')}`,
      )
    }
    await this.db.maps.put(parsed)
    return parsed
  }

  async deleteMap(id: string): Promise<void> {
    // Расписания не удаляются каскадно: ссылки на отсутствующую карту выявляет диагностика.
    await this.db.maps.delete(id)
  }

  async readGroup(id: string): Promise<ReadResult<GroupEntity>> {
    return this.readOne('groups', GroupSchema, id)
  }

  async readGroups(): Promise<ReadListResult<GroupEntity>> {
    return this.readAll('groups', GroupSchema)
  }

  async listGroups(): Promise<GroupEntity[]> {
    const result = await this.readGroups()
    if (!result.ok) throw new StorageCorruptionError(result.diagnostics)
    return result.entities
  }

  async getGroup(id: string): Promise<GroupEntity | undefined> {
    const result = await this.readGroup(id)
    if (!result.ok) throw new StorageCorruptionError(result.diagnostics)
    return result.entity
  }

  async saveGroup(group: GroupEntity): Promise<GroupEntity> {
    const parsed = GroupSchema.parse(group)
    let membershipConflict: GroupMembershipCheck | null = null
    await this.db.transaction('rw', this.db.groups, async () => {
      const groupsResult = await this.readAll('groups', GroupSchema, parsed.id)
      if (!groupsResult.ok) throw new StorageCorruptionError(groupsResult.diagnostics)
      const check = findGroupMembershipConflicts(parsed, groupsResult.entities)
      if (check.conflicts.length > 0) {
        membershipConflict = check
        return
      }
      await this.db.groups.put(parsed)
    })
    if (membershipConflict) throw new GroupMembershipConflictError(membershipConflict)
    return parsed
  }

  async deleteGroup(id: string): Promise<void> {
    await this.db.groups.delete(id)
  }

  async readSchedule(id: string): Promise<ReadResult<ScheduleEntity>> {
    return this.readOne('schedules', ScheduleSchema, id)
  }

  async readSchedules(): Promise<ReadListResult<ScheduleEntity>> {
    return this.readAll('schedules', ScheduleSchema)
  }

  async listSchedules(): Promise<ScheduleEntity[]> {
    const result = await this.readSchedules()
    if (!result.ok) throw new StorageCorruptionError(result.diagnostics)
    return result.entities
  }

  async getSchedule(id: string): Promise<ScheduleEntity | undefined> {
    const result = await this.readSchedule(id)
    if (!result.ok) throw new StorageCorruptionError(result.diagnostics)
    return result.entity
  }

  async saveSchedule(schedule: ScheduleEntity): Promise<ScheduleEntity> {
    const parsed = ScheduleSchema.parse(schedule)
    await this.db.schedules.put(parsed)
    return parsed
  }

  async deleteSchedule(id: string): Promise<void> {
    await this.db.schedules.delete(id)
  }

  async readAnalytics(id: string): Promise<ReadResult<AnalyticsEntity>> {
    return this.readOne('analytics', AnalyticsSchema, id)
  }

  async readAnalyticsList(): Promise<ReadListResult<AnalyticsEntity>> {
    return this.readAll('analytics', AnalyticsSchema)
  }

  async listAnalytics(): Promise<AnalyticsEntity[]> {
    const result = await this.readAnalyticsList()
    if (!result.ok) throw new StorageCorruptionError(result.diagnostics)
    return result.entities
  }

  async getAnalytics(id: string): Promise<AnalyticsEntity | undefined> {
    const result = await this.readAnalytics(id)
    if (!result.ok) throw new StorageCorruptionError(result.diagnostics)
    return result.entity
  }

  async saveAnalytics(analytics: AnalyticsEntity): Promise<AnalyticsEntity> {
    const parsed = AnalyticsSchema.parse(analytics)
    await this.db.analytics.put(parsed)
    return parsed
  }

  async importJson(json: string, options: ImportOptions = {}): Promise<ImportResult> {
    const parsed = parseExchangeDocument(json)
    if (!parsed.ok) {
      return { status: 'rejected', error: parsed.error }
    }
    return this.importParsedDocument(parsed.document, options)
  }

  async importDocument(
    document: ExchangeDocument,
    options: ImportOptions = {},
  ): Promise<ImportResult> {
    const parsed = parseExchangeDocument(document)
    if (!parsed.ok) {
      return { status: 'rejected', error: parsed.error }
    }
    return this.importParsedDocument(parsed.document, options)
  }

  private tableFor(kind: DocumentKind): Table<StoredEntity, string> {
    switch (kind) {
      case 'map':
        return this.db.maps as unknown as Table<StoredEntity, string>
      case 'group':
        return this.db.groups as unknown as Table<StoredEntity, string>
      case 'schedule':
        return this.db.schedules as unknown as Table<StoredEntity, string>
      case 'analytics':
        return this.db.analytics as unknown as Table<StoredEntity, string>
    }
  }

  private async importParsedDocument(
    document: ExchangeDocument,
    options: ImportOptions,
  ): Promise<ImportResult> {
    const table = this.tableFor(document.kind)
    const entity = document.data as StoredEntity

    if (document.kind === 'map') {
      const geometry = validateMapGeometry(document.data)
      if (!geometry.valid) {
        return {
          status: 'rejected',
          error: {
            code: 'INVALID_FORMAT',
            message: 'Документ карты не прошёл геометрическую проверку',
            issues: geometry.issues.map((issue) => ({
              path: issue.field,
              message:
                issue.obstacleId !== undefined && !issue.message.includes(issue.obstacleId)
                  ? `${issue.message} (${issue.obstacleId})`
                  : issue.message,
            })),
          },
        }
      }
    }

    if (options.conflict === 'cancel') {
      return {
        status: 'cancelled',
        document,
        kind: document.kind,
        id: entity.id,
      }
    }

    type TransactionOutcome =
      | { status: 'imported'; diagnostics: Diagnostic[] }
      | { status: 'rejected'; error: ExchangeFormatError }
      | {
          status: 'conflict'
          existing: StoredEntity | null
          reason: ImportConflictReason
        }

    let outcome: TransactionOutcome
    try {
      outcome = await this.db.transaction(
        'rw',
        this.db.maps,
        this.db.groups,
        this.db.schedules,
        this.db.analytics,
        async (): Promise<TransactionOutcome> => {
          const writeImported = async (): Promise<TransactionOutcome> => {
            if (document.kind === 'group') {
              const groupsResult = await this.readAll('groups', GroupSchema, document.data.id)
              if (!groupsResult.ok) {
                throw new StorageCorruptionError(groupsResult.diagnostics)
              }
              const check = findGroupMembershipConflicts(document.data, groupsResult.entities)
              if (check.conflicts.length > 0) {
                return {
                  status: 'rejected',
                  error: {
                    code: 'INVALID_FORMAT',
                    message: membershipConflictMessage(
                      'Документ группы отклонён',
                      check.conflicts,
                    ),
                    issues: membershipConflictIssues(check.conflicts),
                    diagnostics: check.diagnostics,
                  },
                }
              }
            }
            await table.put(entity)
            const diagnostics = await this.collectDiagnosticsAfterImport(
              document.kind,
              entity.id,
            )
            return { status: 'imported', diagnostics }
          }

          const current = (await table.get(entity.id)) as StoredEntity | undefined

          if (options.conflict === undefined) {
            if (current !== undefined) {
              return { status: 'conflict', existing: current, reason: 'exists' }
            }
            return writeImported()
          }

          // options.conflict === 'replace'
          const expected = Object.prototype.hasOwnProperty.call(options, 'expectedExisting')
            ? (options as { expectedExisting?: StoredEntity | null }).expectedExisting
            : undefined

          if (expected === undefined) {
            if (current !== undefined) {
              return { status: 'conflict', existing: current, reason: 'exists' }
            }
            return { status: 'conflict', existing: null, reason: 'deleted' }
          }

          if (expected === null) {
            if (current !== undefined) {
              return { status: 'conflict', existing: current, reason: 'changed' }
            }
            return writeImported()
          }

          if (current === undefined) {
            return { status: 'conflict', existing: null, reason: 'deleted' }
          }

          if (!snapshotsEqual(current, expected)) {
            return { status: 'conflict', existing: current, reason: 'changed' }
          }

          return writeImported()
        },
      )
    } catch (error) {
      return {
        status: 'rejected',
        error: {
          code: 'DIAGNOSTICS_FAILED',
          message: `Не удалось выполнить импорт и проверить зависимости: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        },
      }
    }

    if (outcome.status === 'rejected') {
      return outcome
    }

    if (outcome.status === 'conflict') {
      return {
        status: 'conflict',
        document,
        kind: document.kind,
        id: entity.id,
        existing: outcome.existing,
        reason: outcome.reason,
      }
    }

    return {
      status: 'imported',
      document,
      entity,
      diagnostics: outcome.diagnostics,
    }
  }

  private async collectDiagnosticsAfterImport(
    kind: DocumentKind,
    entityId: string,
  ): Promise<Diagnostic[]> {
    if (kind === 'analytics') return []

    const [maps, groups, schedules] = await Promise.all([
      this.listMaps(),
      this.listGroups(),
      this.listSchedules(),
    ])

    const mapsById = new Map(maps.map((map) => [map.id, map]))
    const diagnostics: Diagnostic[] = []

    if (kind === 'map') {
      const map = mapsById.get(entityId)
      if (!map) return []
      diagnostics.push(...validateMapContext(map))
      for (const schedule of schedules) {
        if (schedule.mapId !== map.id) continue
        diagnostics.push(...validateScheduleContext(schedule, { map, groups }))
      }
      return diagnostics
    }

    if (kind === 'group') {
      const importedGroup = groups.find((group) => group.id === entityId)
      if (!importedGroup) return []
      const importedAgentIds = new Set(importedGroup.members.map((member) => member.id))
      diagnostics.push(
        ...validateGroupMembership(groups).filter(
          (diagnostic) =>
            diagnostic.referenceId !== undefined &&
            importedAgentIds.has(diagnostic.referenceId),
        ),
      )
      for (const schedule of schedules) {
        const referencesGroup =
          schedule.groupBindings.some((binding) => binding.groupId === entityId) ||
          schedule.records.some((record) => record.groupId === entityId)
        if (!referencesGroup) continue
        diagnostics.push(
          ...validateScheduleContext(schedule, {
            map: mapsById.get(schedule.mapId),
            groups,
          }),
        )
      }
      return diagnostics
    }

    const schedule = schedules.find((item) => item.id === entityId)
    if (!schedule) return []
    diagnostics.push(
      ...validateScheduleContext(schedule, {
        map: mapsById.get(schedule.mapId),
        groups,
      }),
    )
    return diagnostics
  }

  async exportScheduleSet(scheduleId: string): Promise<ExportFile[]> {
    const schedule = await this.getSchedule(scheduleId)
    if (!schedule) {
      throw new Error(`Расписание ${scheduleId} не найдено`)
    }

    const files: ExportFile[] = []

    const map = await this.getMap(schedule.mapId)
    if (map) {
      files.push({
        kind: 'map',
        id: map.id,
        fileName: `map-${encodeFileNamePart(map.id)}.json`,
        json: serializeExchangeDocument(createMapDocument(map)),
      })
    }

    const exportedGroups = new Set<string>()
    for (const binding of schedule.groupBindings) {
      if (exportedGroups.has(binding.groupId)) continue
      exportedGroups.add(binding.groupId)
      const group = await this.getGroup(binding.groupId)
      if (group) {
        files.push({
          kind: 'group',
          id: group.id,
          fileName: `group-${encodeFileNamePart(group.id)}.json`,
          json: serializeExchangeDocument(createGroupDocument(group)),
        })
      }
    }

    files.push({
      kind: 'schedule',
      id: schedule.id,
      fileName: `schedule-${encodeFileNamePart(schedule.id)}.json`,
      json: serializeExchangeDocument(createScheduleDocument(schedule)),
    })

    return files
  }

  /** Чистая сериализация аналитики: не читает и не изменяет IndexedDB. */
  async exportAnalyticsJson(analytics: AnalyticsEntity): Promise<string> {
    return serializeExchangeDocument(createAnalyticsDocument(analytics))
  }
}
