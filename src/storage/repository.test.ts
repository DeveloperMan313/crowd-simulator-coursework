import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import {
  GroupMembershipConflictError,
  LocalRepository,
  StorageCorruptionError,
  type ImportOptions,
} from './repository'
import {
  GROUP_ID,
  MAP_ID,
  ROOM_POINT_ID,
  SCHEDULE_ID,
  SECOND_GROUP_ID,
  START_POINT_ID,
  makeAgent,
  makeAnalytics,
  makeGroup,
  makeMap,
  makeRecord,
  makeSchedule,
} from '@/test/fixtures'
import type { MapEntity } from '@/models/map'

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

    const replaced = await repo.importJson(replacementJson, {
      conflict: 'replace',
      expectedExisting: originalMap,
    })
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

  it('отклоняет карту с недопустимой точкой при явном сохранении и импорте без потери данных', async () => {
    const { repo } = newRepository()
    const original = makeMap()
    await repo.saveMap(original)

    const positions = [
      { x: 35, y: 30 },
      { x: 0, y: 5 },
      { x: 62.5, y: 61.5 },
    ]

    for (const position of positions) {
      const invalid = makeMap()
      invalid.points[0]!.position = position

      await expect(repo.saveMap(invalid)).rejects.toThrow('геометрическую проверку')
      expect(await repo.getMap(MAP_ID)).toEqual(original)

      const imported = await repo.importJson(makeDocumentJson(invalid), {
        conflict: 'replace',
        expectedExisting: original,
      })
      expect(imported.status).toBe('rejected')
      if (imported.status === 'rejected') {
        expect(imported.error.code).toBe('INVALID_FORMAT')
        expect(imported.error.issues?.[0]?.path).toBe('points.0.position')
        expect(imported.error.issues?.[0]?.message).toContain(START_POINT_ID)
      }
      expect(await repo.getMap(MAP_ID)).toEqual(original)
      expect(await repo.listMaps()).toHaveLength(1)
    }
  })

  it('сохраняет и импортирует корректную карту с пересечениями и самопересечением', async () => {
    const { repo } = newRepository()
    const map = makeMap()
    map.obstacles = [
      {
        id: 'wall-a',
        name: 'Стена A',
        closed: false,
        vertices: [
          { x: 30, y: 30 },
          { x: 40, y: 40 },
        ],
      },
      {
        id: 'wall-b',
        name: 'Стена B',
        closed: false,
        vertices: [
          { x: 30, y: 40 },
          { x: 40, y: 30 },
        ],
      },
      {
        id: 'bowtie',
        name: 'Самопересечение',
        closed: true,
        vertices: [
          { x: 60, y: 60 },
          { x: 70, y: 70 },
          { x: 60, y: 70 },
          { x: 70, y: 60 },
        ],
      },
    ]

    await expect(repo.saveMap(map)).resolves.toEqual(map)
    expect(await repo.getMap(MAP_ID)).toEqual(map)

    const imported = await repo.importJson(makeDocumentJson(map), { conflict: 'cancel' })
    expect(imported.status).toBe('cancelled')
    expect(await repo.getMap(MAP_ID)).toEqual(map)

    const replaced = await repo.importJson(makeDocumentJson(map), {
      conflict: 'replace',
      expectedExisting: map,
    })
    expect(replaced.status).toBe('imported')
  })

  it('после замены группы с меньшим составом сохраняет расписание и сообщает о нехватке участников', async () => {
    const { repo } = newRepository()
    const originalGroup = makeGroup()
    await repo.saveGroup(originalGroup)
    await repo.saveSchedule(makeSchedule({ count: 3 }))

    const smallGroup = makeGroup({ memberCount: 1 })
    const json = serializeExchangeDocument(createGroupDocument(smallGroup))
    const conflict = await repo.importJson(json)
    expect(conflict.status).toBe('conflict')
    const result = await repo.importJson(json, {
      conflict: 'replace',
      expectedExisting: originalGroup,
    })

    expect(result.status).toBe('imported')
    if (result.status === 'imported') {
      expect(result.diagnostics.map((item) => item.code)).toContain(
        'GROUP_COUNT_EXCEEDS_MEMBERS',
      )
    }
    expect(await repo.getSchedule(SCHEDULE_ID)).toEqual(makeSchedule({ count: 3 }))
    expect(await repo.getGroup(GROUP_ID)).toEqual(smallGroup)
  })

  it('отклоняет сохранение группы с чужим агентом структурной диагностикой и разрешает правку своей', async () => {
    const { repo } = newRepository()
    const owners = makeGroup({
      id: 'group-owners',
      name: 'Владельцы',
      memberIds: ['shared-agent', 'agent-2'],
    })
    await repo.saveGroup(owners)

    const duplicate = makeGroup({
      id: 'group-new',
      name: 'Новая',
      memberIds: ['agent-new', 'shared-agent'],
    })
    let thrown: unknown
    try {
      await repo.saveGroup(duplicate)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(GroupMembershipConflictError)
    if (!(thrown instanceof GroupMembershipConflictError)) return
    expect(thrown.code).toBe('DUPLICATE_AGENT_ID')
    expect(thrown.message).toContain('shared-agent')
    expect(thrown.message).toContain('group-owners')
    expect(thrown.conflicts).toEqual([
      {
        agentId: 'shared-agent',
        memberIndex: 1,
        groupId: 'group-owners',
        groupName: 'Владельцы',
      },
    ])
    expect(thrown.diagnostics).toEqual([
      expect.objectContaining({
        code: 'DUPLICATE_AGENT_ID',
        severity: 'error',
        entityKind: 'group',
        entityId: 'group-new',
        field: 'members.1.id',
        referenceId: 'shared-agent',
        details: {
          agentId: 'shared-agent',
          groupId: 'group-owners',
          groupName: 'Владельцы',
          targetGroupId: 'group-new',
          groupIds: ['group-owners', 'group-new'],
        },
      }),
    ])
    expect(await repo.getGroup('group-new')).toBeUndefined()
    expect(await repo.getGroup('group-owners')).toEqual(owners)

    const edited = {
      ...owners,
      name: 'Владельцы после правки',
      members: [...owners.members, makeAgent('agent-3')],
    }
    await expect(repo.saveGroup(edited)).resolves.toEqual(edited)
    expect(await repo.getGroup('group-owners')).toEqual(edited)

    const target = makeGroup({
      id: 'group-save-target',
      name: 'Целевая сохранения',
      memberIds: ['agent-target-save'],
    })
    await repo.saveGroup(target)
    const blockedReplacement = {
      ...target,
      name: 'Недопустимая замена',
      members: [makeAgent('agent-target-save'), makeAgent('shared-agent')],
    }
    await expect(repo.saveGroup(blockedReplacement)).rejects.toBeInstanceOf(
      GroupMembershipConflictError,
    )
    expect(await repo.getGroup('group-save-target')).toEqual(target)
  })

  it('отклоняет импорт новой и заменяемой группы с пересечением агентов без записи', async () => {
    const { repo } = newRepository()
    const owner = makeGroup({
      id: 'group-owner',
      name: 'Владелец',
      memberIds: ['agent-shared', 'agent-owner'],
    })
    const target = makeGroup({
      id: 'group-target',
      name: 'Целевая',
      memberIds: ['agent-target'],
    })
    await repo.saveGroup(owner)
    await repo.saveGroup(target)

    const newGroup = makeGroup({
      id: 'group-import-new',
      name: 'Новая импортируемая',
      memberIds: ['agent-new', 'agent-shared'],
    })
    const newResult = await repo.importJson(makeDocumentJson(newGroup))
    expect(newResult.status).toBe('rejected')
    if (newResult.status === 'rejected') {
      expect(newResult.error.code).toBe('INVALID_FORMAT')
      expect(newResult.error.message).toContain('agent-shared')
      expect(newResult.error.message).toContain('group-owner')
      expect(newResult.error.issues).toEqual([
        expect.objectContaining({
          path: 'members.1.id',
          message: expect.stringContaining('agent-shared'),
        }),
      ])
      expect(newResult.error.diagnostics).toEqual([
        expect.objectContaining({
          code: 'DUPLICATE_AGENT_ID',
          entityKind: 'group',
          entityId: 'group-import-new',
          field: 'members.1.id',
          referenceId: 'agent-shared',
          details: expect.objectContaining({
            agentId: 'agent-shared',
            groupId: 'group-owner',
            targetGroupId: 'group-import-new',
            groupIds: ['group-owner', 'group-import-new'],
          }),
        }),
      ])
    }
    expect(await repo.getGroup('group-import-new')).toBeUndefined()
    expect(await repo.getGroup('group-owner')).toEqual(owner)
    expect(await repo.getGroup('group-target')).toEqual(target)

    const replacement = {
      ...target,
      name: 'Замена',
      members: [makeAgent('agent-target'), makeAgent('agent-shared')],
    }
    const replacementJson = makeDocumentJson(replacement)
    const conflict = await repo.importJson(replacementJson)
    expect(conflict.status).toBe('conflict')
    if (conflict.status === 'conflict') expect(conflict.existing).toEqual(target)
    expect(await repo.getGroup('group-target')).toEqual(target)

    const rejected = await repo.importJson(replacementJson, {
      conflict: 'replace',
      expectedExisting: target,
    })
    expect(rejected.status).toBe('rejected')
    if (rejected.status === 'rejected') {
      expect(rejected.error.diagnostics?.[0]?.referenceId).toBe('agent-shared')
      expect(rejected.error.issues?.[0]?.path).toBe('members.1.id')
    }
    expect(await repo.getGroup('group-target')).toEqual(target)
    expect(await repo.getGroup('group-owner')).toEqual(owner)

    const validReplacement = {
      ...target,
      name: 'Целевая новая',
      members: [makeAgent('agent-target'), makeAgent('agent-target-2')],
    }
    const imported = await repo.importJson(makeDocumentJson(validReplacement), {
      conflict: 'replace',
      expectedExisting: target,
    })
    expect(imported.status).toBe('imported')
    expect(await repo.getGroup('group-target')).toEqual(validReplacement)
  })

  it('восстанавливает повреждённую целевую группу импортом с актуальным expectedExisting', async () => {
    const { repo, db } = newRepository()
    const corrupted = makeCorruptedGroup('group-corrupt')
    await db.groups.put(corrupted)

    const incoming = makeGroup({
      id: 'group-corrupt',
      name: 'Восстановленная',
      memberIds: ['dup-agent', 'restored-agent'],
    })
    const json = makeDocumentJson(incoming)
    const conflict = await repo.importJson(json)
    expect(conflict.status).toBe('conflict')
    if (conflict.status !== 'conflict') return
    expect(conflict.reason).toBe('exists')
    expect(conflict.existing).toEqual(corrupted)

    const result = await repo.importJson(json, {
      conflict: 'replace',
      expectedExisting: conflict.existing,
    })
    expect(result.status).toBe('imported')
    if (result.status === 'imported') expect(result.entity).toEqual(incoming)
    expect(await repo.getGroup('group-corrupt')).toEqual(incoming)
    expect(await db.groups.get('group-corrupt')).toEqual(incoming)
  })

  it('отклоняет восстановление повреждённой группы при дубле агента у другого владельца', async () => {
    const { repo, db } = newRepository()
    const owner = makeGroup({
      id: 'group-owner-valid',
      name: 'Владелец',
      memberIds: ['shared-agent', 'owner-agent'],
    })
    await repo.saveGroup(owner)
    const targetId = 'group-corrupt-with-owner'
    const corrupted = makeCorruptedGroup(targetId)
    await db.groups.put(corrupted)

    const incoming = makeGroup({
      id: targetId,
      name: 'Восстановленная',
      memberIds: ['restored-agent', 'shared-agent'],
    })
    const json = makeDocumentJson(incoming)
    const conflict = await repo.importJson(json)
    expect(conflict.status).toBe('conflict')
    if (conflict.status !== 'conflict') return

    const rejected = await repo.importJson(json, {
      conflict: 'replace',
      expectedExisting: conflict.existing,
    })
    expect(rejected.status).toBe('rejected')
    if (rejected.status === 'rejected') {
      expect(rejected.error.code).toBe('INVALID_FORMAT')
      expect(rejected.error.diagnostics).toEqual([
        expect.objectContaining({
          code: 'DUPLICATE_AGENT_ID',
          field: 'members.1.id',
          referenceId: 'shared-agent',
          details: expect.objectContaining({
            groupId: 'group-owner-valid',
            targetGroupId: targetId,
            groupIds: ['group-owner-valid', targetId],
          }),
        }),
      ])
    }
    expect(await db.groups.get(targetId)).toEqual(corrupted)
    expect(await db.groups.get('group-owner-valid')).toEqual(owner)
  })

  it('не заменяет повреждённую группу по устаревшему снимку', async () => {
    const { repo, db } = newRepository()
    const targetId = 'group-corrupt-stale'
    const corrupted = makeCorruptedGroup(targetId)
    await db.groups.put(corrupted)
    const stale = makeGroup({
      id: targetId,
      name: 'Устаревший снимок',
      memberIds: ['dup-agent', 'second-agent'],
    })
    const incoming = makeGroup({
      id: targetId,
      name: 'Восстановленная',
      memberIds: ['dup-agent', 'restored-agent'],
    })

    const result = await repo.importJson(makeDocumentJson(incoming), {
      conflict: 'replace',
      expectedExisting: stale,
    })
    expect(result.status).toBe('conflict')
    if (result.status === 'conflict') {
      expect(result.reason).toBe('changed')
      expect(result.existing).toEqual(corrupted)
    }
    expect(await db.groups.get(targetId)).toEqual(corrupted)
  })

  it('сохраняет строгую проверку повреждённых других групп при проверке членства', async () => {
    const { repo, db } = newRepository()
    await db.groups.put(makeCorruptedGroup('group-other-corrupt'))

    const incoming = makeGroup({
      id: 'group-fresh',
      name: 'Новая',
      memberIds: ['fresh-agent'],
    })
    const result = await repo.importJson(makeDocumentJson(incoming))
    expect(result.status).toBe('rejected')
    if (result.status === 'rejected') {
      expect(result.error.code).toBe('DIAGNOSTICS_FAILED')
      expect(result.error.message).toContain('groups')
    }
    expect(await db.groups.get('group-fresh')).toBeUndefined()
  })

  it('атомарно разрешает одновременное сохранение двух групп с общим агентом через два соединения', async () => {
    const name = uniqueDbName('membership-save-two-connections')
    const first = newRepository(name)
    const second = newRepository(name)
    const firstGroup = makeGroup({ id: 'group-a', name: 'A', memberIds: ['shared-agent'] })
    const secondGroup = makeGroup({ id: 'group-b', name: 'B', memberIds: ['shared-agent'] })

    const results = await Promise.allSettled([
      first.repo.saveGroup(firstGroup),
      second.repo.saveGroup(secondGroup),
    ])
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    if (rejected[0]?.status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(GroupMembershipConflictError)
    }

    const stored = await first.repo.listGroups()
    expect(stored).toHaveLength(1)
    expect([firstGroup, secondGroup]).toContainEqual(stored[0])
    expect(await second.repo.listGroups()).toEqual(stored)
  })

  it('атомарно разрешает одновременный импорт двух новых групп с общим агентом через два соединения', async () => {
    const name = uniqueDbName('membership-import-two-connections')
    const first = newRepository(name)
    const second = newRepository(name)
    const firstGroup = makeGroup({
      id: 'group-import-a',
      name: 'A',
      memberIds: ['shared-agent'],
    })
    const secondGroup = makeGroup({
      id: 'group-import-b',
      name: 'B',
      memberIds: ['shared-agent'],
    })

    const results = await Promise.all([
      first.repo.importJson(makeDocumentJson(firstGroup)),
      second.repo.importJson(makeDocumentJson(secondGroup)),
    ])
    expect(results.map((result) => result.status).sort()).toEqual(['imported', 'rejected'])
    const rejected = results.find((result) => result.status === 'rejected')
    expect(rejected?.status).toBe('rejected')
    if (rejected?.status === 'rejected') {
      expect(rejected.error.diagnostics?.[0]?.referenceId).toBe('shared-agent')
    }

    const stored = await first.repo.listGroups()
    expect(stored).toHaveLength(1)
    expect([firstGroup, secondGroup]).toContainEqual(stored[0])
    expect(await second.repo.listGroups()).toEqual(stored)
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

  it('отклоняет некорректные даты и время импортом без изменения сохранённого расписания', async () => {
    const { repo } = newRepository()
    const original = makeSchedule()
    await repo.saveSchedule(original)

    const badDate = makeSchedule()
    badDate.experiment.start = '2026-02-30T10:00'
    const badDateResult = await repo.importJson(makeDocumentJson(badDate), {
      conflict: 'replace',
      expectedExisting: original,
    })
    expect(badDateResult.status).toBe('rejected')
    if (badDateResult.status === 'rejected') {
      expect(badDateResult.error.code).toBe('INVALID_FORMAT')
    }

    const badTime = makeSchedule()
    badTime.records[0]!.interval.start = '25:00'
    const badTimeResult = await repo.importJson(makeDocumentJson(badTime), {
      conflict: 'replace',
      expectedExisting: original,
    })
    expect(badTimeResult.status).toBe('rejected')
    if (badTimeResult.status === 'rejected') {
      expect(badTimeResult.error.code).toBe('INVALID_FORMAT')
    }

    const badAnalytics = makeAnalytics()
    badAnalytics.zones[0]!.observationWindow.from = '2026-02-30T10:00'
    const badAnalyticsResult = await repo.importJson(
      JSON.stringify({ kind: 'analytics', version: 1, data: badAnalytics }),
    )
    expect(badAnalyticsResult.status).toBe('rejected')
    expect(await repo.getSchedule(SCHEDULE_ID)).toEqual(original)
    expect(await repo.getAnalytics('analytics-1')).toBeUndefined()
  })

  it('импортирует расписание с началом 0100-01-01 и возвращает диагностику вместо исключения', async () => {
    const { repo } = newRepository()
    const boundary = makeSchedule({
      experiment: { start: '0100-01-01T00:00', end: '0100-01-02T00:00' },
      records: [
        makeRecord({
          id: 'night',
          interval: { start: '23:30', end: '01:00' },
          rule: { kind: 'daily' },
        }),
      ],
    })

    const result = await repo.importJson(makeDocumentJson(boundary))
    expect(result.status).toBe('imported')
    if (result.status === 'imported') {
      const codes = result.diagnostics.map((item) => item.code)
      expect(codes).toContain('MISSING_MAP')
      expect(codes).toContain('MISSING_GROUP')
    }
    expect(await repo.getSchedule(SCHEDULE_ID)).toEqual(boundary)
  })

  it('не оставляет частичной записи при сбое диагностики после записи', async () => {
    const { repo } = newRepository()
    const incoming = makeMap({ id: 'rollback-map' })
    const prototype = LocalRepository.prototype as unknown as {
      collectDiagnosticsAfterImport: (kind: unknown, entityId: string) => Promise<unknown>
    }
    const spy = vi
      .spyOn(prototype, 'collectDiagnosticsAfterImport')
      .mockRejectedValueOnce(new Error('Сбой диагностики'))
    try {
      const result = await repo.importJson(makeDocumentJson(incoming))
      expect(result.status).toBe('rejected')
      if (result.status === 'rejected') {
        expect(result.error.code).toBe('DIAGNOSTICS_FAILED')
      }
      expect(await repo.getMap('rollback-map')).toBeUndefined()
    } finally {
      spy.mockRestore()
    }

    const original = makeMap()
    await repo.saveMap(original)
    const replacement = makeMap()
    replacement.name = 'Incoming'
    const replacementJson = makeDocumentJson(replacement)
    const conflict = await repo.importJson(replacementJson)
    expect(conflict.status).toBe('conflict')

    const replaceSpy = vi
      .spyOn(prototype, 'collectDiagnosticsAfterImport')
      .mockRejectedValueOnce(new Error('Сбой диагностики при замене'))
    try {
      const replaced = await repo.importJson(replacementJson, {
        conflict: 'replace',
        expectedExisting: original,
      })
      expect(replaced.status).toBe('rejected')
      if (replaced.status === 'rejected') {
        expect(replaced.error.code).toBe('DIAGNOSTICS_FAILED')
      }
      expect(await repo.getMap(MAP_ID)).toEqual(original)
    } finally {
      replaceSpy.mockRestore()
    }
  })

  it('отмена конфликта не пишет даже если запись удалена вторым соединением', async () => {
    const name = uniqueDbName('cancel-two-connections')
    const first = newRepository(name)
    const second = newRepository(name)

    await first.repo.saveMap(makeMap())
    const incoming = makeMap()
    incoming.name = 'Incoming'
    const incomingJson = makeDocumentJson(incoming)
    const conflict = await first.repo.importJson(incomingJson)
    expect(conflict.status).toBe('conflict')

    await second.repo.deleteMap(MAP_ID)
    const cancelled = await first.repo.importJson(incomingJson, { conflict: 'cancel' })
    expect(cancelled.status).toBe('cancelled')
    expect(await first.repo.getMap(MAP_ID)).toBeUndefined()
    expect(await second.repo.getMap(MAP_ID)).toBeUndefined()
  })

  it('замена требует прежнего снимка и запрашивает новое решение при изменении или удалении', async () => {
    const name = uniqueDbName('replace-two-connections')
    const first = newRepository(name)
    const second = newRepository(name)

    const original = makeMap()
    await first.repo.saveMap(original)
    const incoming = makeMap()
    incoming.name = 'Incoming'
    const incomingJson = makeDocumentJson(incoming)

    const conflict = await first.repo.importJson(incomingJson)
    expect(conflict.status).toBe('conflict')
    if (conflict.status !== 'conflict') return

    const elsewhere = makeMap()
    elsewhere.name = 'Saved elsewhere'
    await second.repo.saveMap(elsewhere)

    const changed = await first.repo.importJson(incomingJson, {
      conflict: 'replace',
      expectedExisting: conflict.existing,
    })
    expect(changed.status).toBe('conflict')
    if (changed.status === 'conflict') {
      expect(changed.reason).toBe('changed')
      expect(changed.existing).toEqual(elsewhere)
    }
    expect(await first.repo.getMap(MAP_ID)).toEqual(elsewhere)

    await second.repo.deleteMap(MAP_ID)
    const deleted = await first.repo.importJson(incomingJson, {
      conflict: 'replace',
      expectedExisting: elsewhere,
    })
    expect(deleted.status).toBe('conflict')
    if (deleted.status === 'conflict') {
      expect(deleted.reason).toBe('deleted')
      expect(deleted.existing).toBeNull()
    }
    expect(await first.repo.getMap(MAP_ID)).toBeUndefined()

    const confirmAfterDelete = await first.repo.importJson(incomingJson, {
      conflict: 'replace',
      expectedExisting: null,
    })
    expect(confirmAfterDelete.status).toBe('imported')
    expect((await first.repo.getMap(MAP_ID))?.name).toBe('Incoming')
  })

  it('не разрешает замену без явного expectedExisting даже при отсутствии записи', async () => {
    const { repo } = newRepository()
    const original = makeMap()
    await repo.saveMap(original)
    const incoming = makeMap()
    incoming.name = 'Incoming'
    const incomingJson = makeDocumentJson(incoming)

    const conflict = await repo.importJson(incomingJson)
    expect(conflict.status).toBe('conflict')
    if (conflict.status === 'conflict') expect(conflict.existing).toEqual(original)

    const missing = await repo.importJson(
      incomingJson,
      { conflict: 'replace' } as unknown as ImportOptions,
    )
    expect(missing.status).toBe('conflict')
    if (missing.status === 'conflict') {
      expect(missing.reason).toBe('exists')
      expect(missing.existing).toEqual(original)
    }
    expect(await repo.getMap(MAP_ID)).toEqual(original)

    await repo.deleteMap(MAP_ID)
    const missingDeleted = await repo.importJson(
      incomingJson,
      { conflict: 'replace' } as unknown as ImportOptions,
    )
    expect(missingDeleted.status).toBe('conflict')
    if (missingDeleted.status === 'conflict') {
      expect(missingDeleted.reason).toBe('deleted')
      expect(missingDeleted.existing).toBeNull()
    }
    expect(await repo.getMap(MAP_ID)).toBeUndefined()
  })

  it('два старых подтверждения не затирают изменение и не восстанавливают удалённую запись', async () => {
    const name = uniqueDbName('stale-confirm-two-connections')
    const first = newRepository(name)
    const second = newRepository(name)

    const original = makeMap()
    await first.repo.saveMap(original)
    const incoming = makeMap()
    incoming.name = 'Incoming'
    const incomingJson = makeDocumentJson(incoming)

    const [conflictOne, conflictTwo] = await Promise.all([
      first.repo.importJson(incomingJson),
      second.repo.importJson(incomingJson),
    ])
    expect(conflictOne.status).toBe('conflict')
    expect(conflictTwo.status).toBe('conflict')

    const elsewhere = makeMap()
    elsewhere.name = 'Saved elsewhere'
    await second.repo.saveMap(elsewhere)

    const changedResults = await Promise.all([
      first.repo.importJson(incomingJson, {
        conflict: 'replace',
        expectedExisting: original,
      }),
      first.repo.importJson(incomingJson, {
        conflict: 'replace',
        expectedExisting: original,
      }),
    ])
    for (const result of changedResults) {
      expect(result.status).toBe('conflict')
      if (result.status === 'conflict') {
        expect(result.reason).toBe('changed')
        expect(result.existing).toEqual(elsewhere)
      }
    }
    expect(await first.repo.getMap(MAP_ID)).toEqual(elsewhere)
    expect(await second.repo.getMap(MAP_ID)).toEqual(elsewhere)

    await second.repo.deleteMap(MAP_ID)
    const deletedResults = await Promise.all([
      first.repo.importJson(incomingJson, {
        conflict: 'replace',
        expectedExisting: original,
      }),
      first.repo.importJson(incomingJson, {
        conflict: 'replace',
        expectedExisting: original,
      }),
    ])
    for (const result of deletedResults) {
      expect(result.status).toBe('conflict')
      if (result.status === 'conflict') {
        expect(result.reason).toBe('deleted')
        expect(result.existing).toBeNull()
      }
    }
    expect(await first.repo.getMap(MAP_ID)).toBeUndefined()
    expect(await second.repo.getMap(MAP_ID)).toBeUndefined()
  })

  it('позднее подтверждение после успешной замены и удаления не восстанавливает запись', async () => {
    const name = uniqueDbName('late-confirm-after-delete')
    const first = newRepository(name)
    const second = newRepository(name)

    const original = makeMap()
    await first.repo.saveMap(original)
    const incoming = makeMap()
    incoming.name = 'Incoming'
    const incomingJson = makeDocumentJson(incoming)

    const replaced = await first.repo.importJson(incomingJson, {
      conflict: 'replace',
      expectedExisting: original,
    })
    expect(replaced.status).toBe('imported')
    expect(await second.repo.getMap(MAP_ID)).toEqual(incoming)

    await second.repo.deleteMap(MAP_ID)
    const lateConfirm = await first.repo.importJson(incomingJson, {
      conflict: 'replace',
      expectedExisting: original,
    })
    expect(lateConfirm.status).toBe('conflict')
    if (lateConfirm.status === 'conflict') {
      expect(lateConfirm.reason).toBe('deleted')
      expect(lateConfirm.existing).toBeNull()
    }
    expect(await first.repo.getMap(MAP_ID)).toBeUndefined()
    expect(await second.repo.getMap(MAP_ID)).toBeUndefined()
  })

  it('экспортирует аналитику без записи и замены в IndexedDB', async () => {
    const { repo } = newRepository()
    const fresh = makeAnalytics()
    const exported = await repo.exportAnalyticsJson(fresh)
    expect(JSON.parse(exported)).toMatchObject({ kind: 'analytics', version: 1 })
    expect(await repo.getAnalytics('analytics-1')).toBeUndefined()

    const stored = makeAnalytics()
    stored.name = 'Previously saved'
    await repo.saveAnalytics(stored)
    const exportOnly = makeAnalytics()
    exportOnly.name = 'Export only'
    await repo.exportAnalyticsJson(exportOnly)
    expect((await repo.getAnalytics('analytics-1'))?.name).toBe('Previously saved')
  })

  it('выдаёт разные имена файлов для групп с разными не-ASCII ID', async () => {
    const { repo } = newRepository()
    const firstGroup = makeGroup({ id: 'grp-Я', memberIds: ['agent-ya'] })
    const secondGroup = makeGroup({ id: 'grp-Ю', memberIds: ['agent-yu'] })
    const schedule = makeSchedule({
      groupId: 'grp-Я',
      count: 1,
      extraBindings: [{ groupId: 'grp-Ю', startPointId: START_POINT_ID, count: 1 }],
      records: [
        makeRecord({ id: 'record-1', groupId: 'grp-Я' }),
        makeRecord({
          id: 'record-2',
          groupId: 'grp-Ю',
          interval: { start: '11:00', end: '12:00' },
        }),
      ],
    })

    await repo.saveMap(makeMap())
    await repo.saveGroup(firstGroup)
    await repo.saveGroup(secondGroup)
    await repo.saveSchedule(schedule)

    const files = await repo.exportScheduleSet(SCHEDULE_ID)
    const groupFiles = files.filter((file) => file.kind === 'group')
    expect(groupFiles).toHaveLength(2)
    const names = groupFiles.map((file) => file.fileName)
    expect(new Set(names).size).toBe(2)
    expect(groupFiles.map((file) => file.id).sort()).toEqual(['grp-Ю', 'grp-Я'].sort())
  })

  it('однозначно кодирует непарные суррогаты в именах файлов без коллизий', async () => {
    const { repo } = newRepository()
    const ids = ['grp-\ud800', 'grp-\ud801', 'grp-\ufffd', 'grp-~uD800']
    for (const [index, id] of ids.entries()) {
      await repo.saveGroup(makeGroup({ id, memberIds: [`agent-${index}`] }))
    }
    await repo.saveMap(makeMap())
    await repo.saveSchedule(
      makeSchedule({
        groupId: ids[0]!,
        count: 1,
        extraBindings: ids.slice(1).map((id) => ({
          groupId: id,
          startPointId: START_POINT_ID,
          count: 1,
        })),
        records: [makeRecord({ id: 'record-1', groupId: ids[0]! })],
      }),
    )

    const files = await repo.exportScheduleSet(SCHEDULE_ID)
    const groupFiles = files.filter((file) => file.kind === 'group')
    expect(groupFiles.map((file) => file.id)).toEqual(ids)
    expect(groupFiles.map((file) => file.fileName)).toEqual([
      'group-grp-~uD800.json',
      'group-grp-~uD801.json',
      'group-grp-~EF~BF~BD.json',
      'group-grp-~7EuD800.json',
    ])
    expect(new Set(groupFiles.map((file) => file.fileName)).size).toBe(ids.length)
  })

  it('валидирует чтение из IndexedDB и сообщает о повреждённых записях', async () => {
    const { db, repo } = newRepository()
    const valid = makeMap({ id: 'map-valid' })
    await repo.saveMap(valid)
    const corrupted = makeMap()
    corrupted.bounds.width = 0
    await db.maps.put(corrupted as unknown as MapEntity)

    await expect(repo.getMap(MAP_ID)).rejects.toBeInstanceOf(StorageCorruptionError)
    await expect(repo.listMaps()).rejects.toBeInstanceOf(StorageCorruptionError)

    const single = await repo.readMap(MAP_ID)
    expect(single.ok).toBe(false)
    if (!single.ok) {
      expect(single.diagnostics[0]).toMatchObject({
        code: 'CORRUPTED_RECORD',
        table: 'maps',
        recordId: MAP_ID,
      })
      expect(single.diagnostics[0]?.issues.some((issue) => issue.path === 'bounds.width')).toBe(
        true,
      )
    }

    const list = await repo.readMaps()
    expect(list.ok).toBe(false)
    if (!list.ok) {
      expect(list.entities.map((map) => map.id)).toEqual(['map-valid'])
      expect(list.diagnostics).toHaveLength(1)
    }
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

function makeCorruptedGroup(id: string): ReturnType<typeof makeGroup> {
  const group = makeGroup({
    id,
    name: 'Повреждённая',
    memberIds: ['dup-agent', 'second-agent'],
  })
  group.members[1]!.id = group.members[0]!.id
  return group
}

function makeDocumentJson(data: ReturnType<typeof makeMap> | ReturnType<typeof makeGroup> | ReturnType<typeof makeSchedule>): string {
  if ('bounds' in data) return serializeExchangeDocument(createMapDocument(data))
  if ('members' in data) return serializeExchangeDocument(createGroupDocument(data))
  return serializeExchangeDocument({
    kind: 'schedule',
    version: 1,
    data,
  })
}
