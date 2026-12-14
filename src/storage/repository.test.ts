import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createGroupDocument,
  createMapDocument,
  serializeExchangeDocument,
} from '@/models/documents'
import { getMissingGroupIds } from '@/models/diagnostics'
import { selectActiveMembers } from '@/models/group'
import {
  validateDataset,
  validateExperimentContext,
  validateScheduleContext,
} from '@/models/validation'
import { createDatabase, type CrowdSimulatorDatabase } from './db'
import { LocalRepository } from './repository'
import {
  GROUP_ID,
  MAP_ID,
  ROOM_POINT_ID,
  SCHEDULE_ID,
  SECOND_GROUP_ID,
  START_POINT_ID,
  makeGroup,
  makeMap,
  makeRecord,
  makeSchedule,
} from '@/test/fixtures'

let counter = 0
const databases: CrowdSimulatorDatabase[] = []

function uniqueDbName(prefix: string): string {
  counter += 1
  return `${prefix}-${Date.now()}-${counter}-${Math.random().toString(36).slice(2)}`
}

function newRepository(name = uniqueDbName('crowd-test')) {
  const db = createDatabase(name)
  databases.push(db)
  return { db, repo: new LocalRepository(db), name }
}

afterEach(async () => {
  while (databases.length > 0) {
    const db = databases.pop()!
    try {
      await db.delete()
    } catch {
      db.close()
    }
  }
})

describe('IndexedDB через Dexie', () => {
  it('сохраняет сущности по команде и находит их после повторного открытия базы', async () => {
    const name = uniqueDbName('reload-test')
    const first = newRepository(name)

    const map = makeMap()
    const group = makeGroup()
    const schedule = makeSchedule({ count: 2 })
    await first.repo.saveMap(map)
    await first.repo.saveGroup(group)
    await first.repo.saveSchedule(schedule)

    first.db.close()

    const secondDb = createDatabase(name)
    databases.push(secondDb)
    const secondRepo = new LocalRepository(secondDb)

    expect(await secondRepo.getMap(MAP_ID)).toEqual(map)
    expect(await secondRepo.getGroup(GROUP_ID)).toEqual(group)
    expect(await secondRepo.getSchedule(SCHEDULE_ID)).toEqual(schedule)
    expect((await secondRepo.getGroup(GROUP_ID))?.members.map((member) => member.id)).toEqual([
      'agent-1',
      'agent-2',
      'agent-3',
    ])
  })

  it('экспортирует карту, связанные группы и расписание отдельными файлами и импортирует комплект в чистом профиле', async () => {
    const source = newRepository()
    const map = makeMap()
    const firstGroup = makeGroup()
    const secondGroup = makeGroup({ id: SECOND_GROUP_ID, memberIds: ['agent-b1', 'agent-b2'] })
    const schedule = makeSchedule({
      count: 2,
      extraBindings: [
        { groupId: SECOND_GROUP_ID, startPointId: START_POINT_ID, count: 1 },
      ],
      records: [
        makeRecord({ id: 'record-1', groupId: GROUP_ID }),
        makeRecord({
          id: 'record-2',
          groupId: SECOND_GROUP_ID,
          interval: { start: '11:00', end: '12:00' },
        }),
      ],
    })

    await source.repo.saveMap(map)
    await source.repo.saveGroup(firstGroup)
    await source.repo.saveGroup(secondGroup)
    await source.repo.saveSchedule(schedule)

    const files = await source.repo.exportScheduleSet(SCHEDULE_ID)
    expect(files.map((file) => file.kind)).toEqual(['map', 'group', 'group', 'schedule'])
    expect(files.every((file) => file.json.includes('"kind"'))).toBe(true)

    await source.db.delete()
    databases.splice(databases.indexOf(source.db), 1)

    const target = newRepository()
    for (const file of files) {
      const result = await target.repo.importJson(file.json)
      expect(result.status).toBe('imported')
    }

    const importedMap = await target.repo.getMap(MAP_ID)
    const importedGroup = await target.repo.getGroup(GROUP_ID)
    const importedSecond = await target.repo.getGroup(SECOND_GROUP_ID)
    const importedSchedule = await target.repo.getSchedule(SCHEDULE_ID)

    expect(importedMap).toEqual(map)
    expect(importedGroup?.members.map((member) => member.id)).toEqual([
      'agent-1',
      'agent-2',
      'agent-3',
    ])
    expect(importedSecond?.members.map((member) => member.id)).toEqual(['agent-b1', 'agent-b2'])
    expect(importedSchedule).toEqual(schedule)
    expect(importedSchedule?.groupBindings.map((binding) => binding.groupId)).toEqual([
      GROUP_ID,
      SECOND_GROUP_ID,
    ])

    const contextResult = validateExperimentContext({
      map: importedMap,
      schedule: importedSchedule!,
      groups: [importedGroup!, importedSecond!],
    })
    expect(contextResult.diagnostics).toEqual([])
    expect(contextResult.ready).toBe(true)

    expect(selectActiveMembers(importedGroup!, importedSchedule!.groupBindings[0]!.count)).toEqual(
      importedGroup!.members.slice(0, 2),
    )
    expect((await target.repo.getGroup(GROUP_ID))?.members).toHaveLength(3)
  })

  it('при коллизии ID не меняет сохранённые данные до явной замены и выявляет ставшие недействительными ссылки', async () => {
    const { repo } = newRepository()
    const originalMap = makeMap()
    const group = makeGroup()
    const schedule = makeSchedule()
    await repo.saveMap(originalMap)
    await repo.saveGroup(group)
    await repo.saveSchedule(schedule)

    const replacementMap = makeMap({ omitPointIds: [ROOM_POINT_ID] })
    const replacementJson = serializeExchangeDocument(createMapDocument(replacementMap))

    const conflict = await repo.importJson(replacementJson)
    expect(conflict.status).toBe('conflict')
    if (conflict.status === 'conflict') {
      expect(conflict.kind).toBe('map')
      expect(conflict.id).toBe(MAP_ID)
    }
    expect(await repo.getMap(MAP_ID)).toEqual(originalMap)
    expect(await repo.getSchedule(SCHEDULE_ID)).toEqual(schedule)
    expect(
      validateScheduleContext(schedule, { map: await repo.getMap(MAP_ID), groups: [group] }),
    ).toEqual([])

    const cancelled = await repo.importJson(replacementJson, { conflict: 'cancel' })
    expect(cancelled.status).toBe('cancelled')
    expect(await repo.getMap(MAP_ID)).toEqual(originalMap)
    expect(await repo.getSchedule(SCHEDULE_ID)).toEqual(schedule)

    const replaced = await repo.importJson(replacementJson, { conflict: 'replace' })
    expect(replaced.status).toBe('imported')
    if (replaced.status === 'imported') {
      expect(replaced.diagnostics.map((item) => item.code)).toContain('MISSING_DESTINATION_POINT')
      expect(
        replaced.diagnostics.find((item) => item.code === 'MISSING_DESTINATION_POINT')
          ?.referenceId,
      ).toBe(ROOM_POINT_ID)
    }
    expect(await repo.getMap(MAP_ID)).toEqual(replacementMap)
    expect(await repo.getSchedule(SCHEDULE_ID)).toEqual(schedule)
  })

  it('после замены группы с меньшим составом сохраняет расписание и сообщает о нехватке участников', async () => {
    const { repo } = newRepository()
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(makeSchedule({ count: 3 }))

    const smallGroup = makeGroup({ memberCount: 1 })
    const json = serializeExchangeDocument(createGroupDocument(smallGroup))
    const result = await repo.importJson(json, { conflict: 'replace' })

    expect(result.status).toBe('imported')
    if (result.status === 'imported') {
      expect(result.diagnostics.map((item) => item.code)).toContain(
        'GROUP_COUNT_EXCEEDS_MEMBERS',
      )
    }
    expect(await repo.getSchedule(SCHEDULE_ID)).toEqual(makeSchedule({ count: 3 }))
    expect(await repo.getGroup(GROUP_ID)).toEqual(smallGroup)
  })

  it('отклоняет битый файл, неизвестную версию и неверный формат без подмены сохранённых данных', async () => {
    const { repo } = newRepository()
    const original = makeMap()
    await repo.saveMap(original)

    const malformed = await repo.importJson('{')
    expect(malformed.status).toBe('rejected')
    if (malformed.status === 'rejected') expect(malformed.error.code).toBe('INVALID_JSON')

    const futureVersion = await repo.importJson(
      JSON.stringify({
        kind: 'map',
        version: 2,
        data: makeMap({ id: 'future-map' }),
      }),
    )
    expect(futureVersion.status).toBe('rejected')
    if (futureVersion.status === 'rejected') {
      expect(futureVersion.error.code).toBe('UNSUPPORTED_VERSION')
      expect(futureVersion.error.message).toContain('версия 1')
    }
    expect(await repo.getMap('future-map')).toBeUndefined()

    const wrongFormat = await repo.importJson(
      JSON.stringify({
        kind: 'map',
        version: 1,
        data: { ...original, id: 'wrong-format', bounds: { x: 0, y: 0, width: 0, height: 0 } },
      }),
    )
    expect(wrongFormat.status).toBe('rejected')
    if (wrongFormat.status === 'rejected') expect(wrongFormat.error.code).toBe('INVALID_FORMAT')
    expect(await repo.getMap('wrong-format')).toBeUndefined()

    expect(await repo.getMap(MAP_ID)).toEqual(original)
    expect(await repo.listMaps()).toHaveLength(1)
  })

  it('показывает отсутствующие ID групп при импорте расписания и разрешает запуск после импорта групп', async () => {
    const { repo } = newRepository()
    await repo.importJson(makeDocumentJson(makeMap()))

    const scheduleResult = await repo.importJson(makeDocumentJson(makeSchedule()))
    expect(scheduleResult.status).toBe('imported')
    if (scheduleResult.status === 'imported') {
      expect(getMissingGroupIds(scheduleResult.diagnostics)).toEqual([GROUP_ID])
      expect(scheduleResult.diagnostics.map((item) => item.code)).not.toContain('MISSING_MAP')
    }
    expect(await repo.getSchedule(SCHEDULE_ID)).toBeDefined()

    const groupResult = await repo.importJson(makeDocumentJson(makeGroup()))
    expect(groupResult.status).toBe('imported')
    if (groupResult.status === 'imported') {
      expect(groupResult.diagnostics).toEqual([])
    }

    const context = validateExperimentContext({
      map: await repo.getMap(MAP_ID),
      schedule: (await repo.getSchedule(SCHEDULE_ID))!,
      groups: await repo.listGroups(),
    })
    expect(context.ready).toBe(true)
    expect(context.diagnostics).toEqual([])

    const allDiagnostics = validateDataset({
      maps: await repo.listMaps(),
      groups: await repo.listGroups(),
      schedules: await repo.listSchedules(),
    })
    expect(allDiagnostics).toEqual([])
  })

  it('сохраняет состав при изменении N в расписании и отдаёт первых N без мутации', async () => {
    const { repo } = newRepository()
    const group = makeGroup()
    await repo.saveMap(makeMap())
    await repo.saveGroup(group)

    await repo.saveSchedule(makeSchedule({ count: 2 }))
    const savedSchedule = await repo.getSchedule(SCHEDULE_ID)
    const savedGroup = await repo.getGroup(GROUP_ID)
    expect(savedGroup?.members.map((member) => member.id)).toEqual([
      'agent-1',
      'agent-2',
      'agent-3',
    ])
    expect(selectActiveMembers(savedGroup!, savedSchedule!.groupBindings[0]!.count).map((a) => a.id)).toEqual([
      'agent-1',
      'agent-2',
    ])

    const schedule = structuredClone(savedSchedule!)
    schedule.groupBindings[0]!.count = 3
    await repo.saveSchedule(schedule)

    const afterIncrease = await repo.getGroup(GROUP_ID)
    expect(afterIncrease).toEqual(group)
    expect(
      selectActiveMembers(afterIncrease!, (await repo.getSchedule(SCHEDULE_ID))!.groupBindings[0]!.count).map(
        (member) => member.id,
      ),
    ).toEqual(['agent-1', 'agent-2', 'agent-3'])
  })
})

function makeDocumentJson(data: ReturnType<typeof makeMap> | ReturnType<typeof makeGroup> | ReturnType<typeof makeSchedule>): string {
  if ('bounds' in data) return serializeExchangeDocument(createMapDocument(data))
  if ('members' in data) return serializeExchangeDocument(createGroupDocument(data))
  return serializeExchangeDocument({
    kind: 'schedule',
    version: 1,
    data,
  })
}
