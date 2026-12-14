import type { Table } from 'dexie'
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
  parseExchangeDocument,
  serializeExchangeDocument,
  type DocumentKind,
  type ExchangeDocument,
  type ExchangeFormatError,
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

export interface ImportOptions {
  /** Без явного решения при совпадении ID импорт не пишет данные. */
  conflict?: 'replace' | 'cancel'
}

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
  existing: StoredEntity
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

function safeFileNamePart(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_')
}

export class LocalRepository {
  constructor(readonly db: CrowdSimulatorDatabase) {}

  async listMaps(): Promise<MapEntity[]> {
    return this.db.maps.toArray()
  }

  async getMap(id: string): Promise<MapEntity | undefined> {
    return this.db.maps.get(id)
  }

  async saveMap(map: MapEntity): Promise<MapEntity> {
    const parsed = MapSchema.parse(map)
    await this.db.maps.put(parsed)
    return parsed
  }

  async deleteMap(id: string): Promise<void> {
    // Расписания не удаляются каскадно: ссылки на отсутствующую карту выявляет диагностика.
    await this.db.maps.delete(id)
  }

  async listGroups(): Promise<GroupEntity[]> {
    return this.db.groups.toArray()
  }

  async getGroup(id: string): Promise<GroupEntity | undefined> {
    return this.db.groups.get(id)
  }

  async saveGroup(group: GroupEntity): Promise<GroupEntity> {
    const parsed = GroupSchema.parse(group)
    await this.db.groups.put(parsed)
    return parsed
  }

  async deleteGroup(id: string): Promise<void> {
    await this.db.groups.delete(id)
  }

  async listSchedules(): Promise<ScheduleEntity[]> {
    return this.db.schedules.toArray()
  }

  async getSchedule(id: string): Promise<ScheduleEntity | undefined> {
    return this.db.schedules.get(id)
  }

  async saveSchedule(schedule: ScheduleEntity): Promise<ScheduleEntity> {
    const parsed = ScheduleSchema.parse(schedule)
    await this.db.schedules.put(parsed)
    return parsed
  }

  async deleteSchedule(id: string): Promise<void> {
    await this.db.schedules.delete(id)
  }

  async listAnalytics(): Promise<AnalyticsEntity[]> {
    return this.db.analytics.toArray()
  }

  async getAnalytics(id: string): Promise<AnalyticsEntity | undefined> {
    return this.db.analytics.get(id)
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

    type TransactionOutcome =
      | { status: 'created' }
      | { status: 'replaced' }
      | { status: 'conflict'; existing: StoredEntity }
      | { status: 'cancelled' }

    const outcome: TransactionOutcome = await this.db.transaction('rw', table, async () => {
      const existing = await table.get(entity.id)
      if (existing) {
        if (!options.conflict) return { status: 'conflict', existing }
        if (options.conflict === 'cancel') return { status: 'cancelled' }
        await table.put(entity)
        return { status: 'replaced' }
      }
      await table.put(entity)
      return { status: 'created' }
    })

    if (outcome.status === 'conflict') {
      return {
        status: 'conflict',
        document,
        kind: document.kind,
        id: entity.id,
        existing: outcome.existing,
      }
    }

    if (outcome.status === 'cancelled') {
      return {
        status: 'cancelled',
        document,
        kind: document.kind,
        id: entity.id,
      }
    }

    const diagnostics = await this.collectDiagnosticsAfterImport(document.kind, entity.id)
    return {
      status: 'imported',
      document,
      entity,
      diagnostics,
    }
  }

  private async collectDiagnosticsAfterImport(
    kind: DocumentKind,
    entityId: string,
  ): Promise<Diagnostic[]> {
    const [maps, groups, schedules] = await Promise.all([
      this.listMaps(),
      this.listGroups(),
      this.listSchedules(),
    ])

    if (kind === 'analytics') return []

    const mapsById = new Map(maps.map((map) => [map.id, map]))
    const diagnostics: Diagnostic[] = []

    if (kind === 'map') {
      const map = mapsById.get(entityId)
      if (!map) return []
      diagnostics.push(...validateMapContext(map))
      for (const schedule of schedules) {
        if (schedule.mapId !== map.id) continue
        diagnostics.push(
          ...validateScheduleContext(schedule, { map, groups }),
        )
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
            diagnostic.referenceId !== undefined && importedAgentIds.has(diagnostic.referenceId),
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
        fileName: `map-${safeFileNamePart(map.id)}.json`,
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
          fileName: `group-${safeFileNamePart(group.id)}.json`,
          json: serializeExchangeDocument(createGroupDocument(group)),
        })
      }
    }

    files.push({
      kind: 'schedule',
      id: schedule.id,
      fileName: `schedule-${safeFileNamePart(schedule.id)}.json`,
      json: serializeExchangeDocument(createScheduleDocument(schedule)),
    })

    return files
  }

  async exportAnalyticsJson(analytics: AnalyticsEntity): Promise<string> {
    return serializeExchangeDocument(createAnalyticsDocument(await this.saveAnalytics(analytics)))
  }
}
