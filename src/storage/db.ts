import Dexie, { type Table } from 'dexie'
import type { AnalyticsEntity } from '@/models/analytics'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'

export const DB_NAME = 'crowd-simulator'

/** Версия схемы локальной IndexedDB, независимая от версии JSON-документов. */
export const DB_SCHEMA_VERSION = 1

export class CrowdSimulatorDatabase extends Dexie {
  maps!: Table<MapEntity, string>
  groups!: Table<GroupEntity, string>
  schedules!: Table<ScheduleEntity, string>
  analytics!: Table<AnalyticsEntity, string>

  constructor(name = DB_NAME) {
    super(name)
    this.version(DB_SCHEMA_VERSION).stores({
      maps: 'id, name',
      groups: 'id, name',
      schedules: 'id, mapId, name',
      analytics: 'id, mapId, name',
    })
  }
}

let defaultDatabase: CrowdSimulatorDatabase | null = null

export function getDatabase(): CrowdSimulatorDatabase {
  if (!defaultDatabase) {
    defaultDatabase = new CrowdSimulatorDatabase()
  }
  return defaultDatabase
}

export function createDatabase(name?: string): CrowdSimulatorDatabase {
  return new CrowdSimulatorDatabase(name)
}
