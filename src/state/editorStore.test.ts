import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createMapDocument,
  serializeExchangeDocument,
} from '@/models/documents'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'
import { createDatabase, type CrowdSimulatorDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'
import { useEditorStore } from './editorStore'
import {
  GROUP_ID,
  MAP_ID,
  ROOM_POINT_ID,
  SCHEDULE_ID,
  makeGroup,
  makeMap,
  makeSchedule,
} from '@/test/fixtures'

let counter = 0
const databases: CrowdSimulatorDatabase[] = []

function createTestRepository() {
  counter += 1
  const db = createDatabase(
    `crowd-state-test-${Date.now()}-${counter}-${Math.random().toString(36).slice(2)}`,
  )
  databases.push(db)
  return { db, repo: new LocalRepository(db) }
}

function controlledRepository<T>(persist: (entity: T) => Promise<T>) {
  const calls: Array<{ entity: T; complete: () => Promise<T> }> = []
  return {
    calls,
    save: (entity: T) => {
      let resolve!: (value: T) => void
      const promise = new Promise<T>((done) => {
        resolve = done
      })
      calls.push({
        entity,
        async complete() {
          const saved = await persist(entity)
          resolve(saved)
          return saved
        },
      })
      return promise
    },
  }
}

beforeEach(() => {
  useEditorStore.getState().clearMapDraft()
  useEditorStore.getState().clearGroupDraft()
  useEditorStore.getState().clearScheduleDraft()
  useEditorStore.getState().clearImportConflict()
})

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

describe('Zustand-состояние редакторов', () => {
  it('загрузка и правка черновика карты не меняют сохранённое до явной команды', async () => {
    const { repo } = createTestRepository()
    const saved = makeMap()
    await repo.saveMap(saved)

    useEditorStore.getState().openMapDraft(saved)
    expect(useEditorStore.getState().maps.dirty).toBe(false)

    useEditorStore.getState().updateMapDraft((draft) => {
      draft.name = 'Черновик карты'
      draft.points[0]!.name = 'Новый вход'
      return draft
    })
    expect(useEditorStore.getState().maps.dirty).toBe(true)
    expect(useEditorStore.getState().maps.original?.name).toBe('Этаж 1')
    expect(await repo.getMap(MAP_ID)).toEqual(saved)

    useEditorStore.getState().revertMapDraft()
    expect(useEditorStore.getState().maps.dirty).toBe(false)
    expect(useEditorStore.getState().maps.draft?.name).toBe('Этаж 1')
    expect(await repo.getMap(MAP_ID)).toEqual(saved)

    useEditorStore.getState().updateMapDraft((draft) => {
      draft.name = 'Сохранённая карта'
      draft.points[1]!.position = { x: 25, y: 25 }
      return draft
    })
    const result = await useEditorStore.getState().saveMapDraft(repo)
    expect(result.status).toBe('saved')
    expect(useEditorStore.getState().maps.dirty).toBe(false)

    const stored = await repo.getMap(MAP_ID)
    expect(stored?.name).toBe('Сохранённая карта')
    expect(stored?.points[1]?.position).toEqual({ x: 25, y: 25 })
    expect(stored?.points.map((point) => point.id)).toEqual(
      saved.points.map((point) => point.id),
    )
  })

  it('не записывает невалидный черновик и сохраняет ID и порядок состава группы', async () => {
    const { repo } = createTestRepository()
    const group = makeGroup()
    await repo.saveGroup(group)

    useEditorStore.getState().openGroupDraft(group)
    useEditorStore.getState().updateGroupDraft((draft) => {
      draft.name = ''
      return draft
    })
    const invalid = await useEditorStore.getState().saveGroupDraft(repo)
    expect(invalid.status).toBe('invalid')
    expect(await repo.getGroup(GROUP_ID)).toEqual(group)

    useEditorStore.getState().updateGroupDraft((draft) => {
      draft.name = 'Студенты'
      draft.members[1]!.maxSpeedMps = 1.8
      return draft
    })
    const saved = await useEditorStore.getState().saveGroupDraft(repo)
    expect(saved.status).toBe('saved')
    const stored = await repo.getGroup(GROUP_ID)
    expect(stored?.members.map((member) => member.id)).toEqual(['agent-1', 'agent-2', 'agent-3'])
    expect(stored?.members[1]?.maxSpeedMps).toBe(1.8)
    expect(stored?.members[0]?.id).toBe('agent-1')
  })

  it('сохраняет черновик расписания только явной командой', async () => {
    const { repo } = createTestRepository()
    const schedule = makeSchedule()
    await repo.saveSchedule(schedule)

    useEditorStore.getState().openScheduleDraft(schedule)
    useEditorStore.getState().updateScheduleDraft((draft) => {
      draft.records[0]!.interval = { start: '09:15', end: '10:15' }
      return draft
    })
    expect(await repo.getSchedule(SCHEDULE_ID)).toEqual(schedule)

    const result = await useEditorStore.getState().saveScheduleDraft(repo)
    expect(result.status).toBe('saved')
    expect((await repo.getSchedule(SCHEDULE_ID))?.records[0]?.interval).toEqual({
      start: '09:15',
      end: '10:15',
    })
  })

  it('хранит конфликт импорта до явной отмены или замены', async () => {
    const { repo } = createTestRepository()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(makeSchedule())

    const replacementMap = makeMap({ omitPointIds: [ROOM_POINT_ID] })
    const replacementJson = serializeExchangeDocument(createMapDocument(replacementMap))
    const conflict = await repo.importJson(replacementJson)
    expect(conflict.status).toBe('conflict')
    if (conflict.status !== 'conflict') return

    useEditorStore.getState().holdImportConflict(conflict)
    expect(useEditorStore.getState().pendingImport?.id).toBe(MAP_ID)

    const cancelled = await useEditorStore
      .getState()
      .resolveImportConflict(repo, 'cancel')
    expect(cancelled?.status).toBe('cancelled')
    expect(useEditorStore.getState().pendingImport).toBeNull()
    expect((await repo.getMap(MAP_ID))?.points).toHaveLength(2)

    const secondConflict = await repo.importJson(replacementJson)
    expect(secondConflict.status).toBe('conflict')
    if (secondConflict.status !== 'conflict') return
    useEditorStore.getState().holdImportConflict(secondConflict)

    const replaced = await useEditorStore
      .getState()
      .resolveImportConflict(repo, 'replace')
    expect(replaced?.status).toBe('imported')
    if (replaced?.status === 'imported') {
      expect(replaced.diagnostics.map((item) => item.code)).toContain('MISSING_DESTINATION_POINT')
    }
    expect((await repo.getMap(MAP_ID))?.points).toHaveLength(1)
    expect(await repo.getSchedule(SCHEDULE_ID)).toBeDefined()
  })

  it('сохраняет A в БД, оставляя правку до B несохранённой относительно новой базы', async () => {
    const { repo } = createTestRepository()
    const initial = makeMap()
    await repo.saveMap(initial)

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))

    const controlled = controlledRepository<MapEntity>((map) => repo.saveMap(map))
    const saving = useEditorStore.getState().saveMapDraft({ saveMap: controlled.save })

    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта B' }))
    expect(useEditorStore.getState().maps.draft?.name).toBe('Карта B')
    expect(useEditorStore.getState().maps.dirty).toBe(true)
    expect(await repo.getMap(MAP_ID)).toEqual(initial)
    expect(controlled.calls).toHaveLength(1)
    expect(controlled.calls[0]?.entity.name).toBe('Карта A')

    await controlled.calls[0]!.complete()
    const result = await saving
    expect(result).toMatchObject({ status: 'saved' })
    if (result.status === 'saved') {
      expect(result.entity.name).toBe('Карта A')
    }

    const slot = useEditorStore.getState().maps
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.original?.name).toBe('Карта A')
    expect(slot.dirty).toBe(true)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')
  })

  it('не откатывает поздно открытую другую карту завершением предыдущей записи', async () => {
    const { repo } = createTestRepository()
    const source = makeMap()
    const other = makeMap({ id: 'map-2' })
    await repo.saveMap(source)

    useEditorStore.getState().openMapDraft(source)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const controlled = controlledRepository<MapEntity>((map) => repo.saveMap(map))
    const saving = useEditorStore.getState().saveMapDraft({ saveMap: controlled.save })

    useEditorStore.getState().openMapDraft(other)
    useEditorStore
      .getState()
      .updateMapDraft((draft) => ({ ...draft, name: 'Другая карта B' }))

    await controlled.calls[0]!.complete()
    await saving

    const slot = useEditorStore.getState().maps
    expect(slot.draft?.id).toBe('map-2')
    expect(slot.draft?.name).toBe('Другая карта B')
    expect(slot.original?.id).toBe('map-2')
    expect(slot.original?.name).toBe('Этаж 1')
    expect(slot.dirty).toBe(true)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')
  })

  it('не откатывает повторно открытый черновик завершением предыдущей записи', async () => {
    const { repo } = createTestRepository()
    const initial = makeMap()
    await repo.saveMap(initial)

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const controlled = controlledRepository<MapEntity>((map) => repo.saveMap(map))
    const saving = useEditorStore.getState().saveMapDraft({ saveMap: controlled.save })

    const reopened = { ...initial, name: 'Открыта заново' }
    useEditorStore.getState().openMapDraft(reopened)

    await controlled.calls[0]!.complete()
    await saving

    const slot = useEditorStore.getState().maps
    expect(slot.draft?.name).toBe('Открыта заново')
    expect(slot.original?.name).toBe('Открыта заново')
    expect(slot.dirty).toBe(false)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')
  })

  it('не откатывает сброс и закрытие черновика завершением записи', async () => {
    const { repo } = createTestRepository()
    const initial = makeMap()
    await repo.saveMap(initial)

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const revertedSave = controlledRepository<MapEntity>((map) => repo.saveMap(map))
    const savingAfterRevert = useEditorStore
      .getState()
      .saveMapDraft({ saveMap: revertedSave.save })
    useEditorStore.getState().revertMapDraft()

    await revertedSave.calls[0]!.complete()
    await savingAfterRevert

    let slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Этаж 1')
    expect(slot.draft?.name).toBe('Этаж 1')
    expect(slot.dirty).toBe(false)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта B' }))
    const clearedSave = controlledRepository<MapEntity>((map) => repo.saveMap(map))
    const savingAfterClear = useEditorStore
      .getState()
      .saveMapDraft({ saveMap: clearedSave.save })
    useEditorStore.getState().clearMapDraft()

    await clearedSave.calls[0]!.complete()
    await savingAfterClear

    slot = useEditorStore.getState().maps
    expect(slot.original).toBeNull()
    expect(slot.draft).toBeNull()
    expect(slot.dirty).toBe(false)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта B')
  })

  it('учитывает перекрытие сохранений группы и расписания при правке до B', async () => {
    const { repo } = createTestRepository()
    const group = makeGroup()
    const schedule = makeSchedule()
    await repo.saveGroup(group)
    await repo.saveSchedule(schedule)

    useEditorStore.getState().openGroupDraft(group)
    useEditorStore.getState().updateGroupDraft((draft) => ({ ...draft, name: 'Группа A' }))
    const groupSave = controlledRepository<GroupEntity>((entity) => repo.saveGroup(entity))
    const savingGroup = useEditorStore
      .getState()
      .saveGroupDraft({ saveGroup: groupSave.save })
    useEditorStore.getState().updateGroupDraft((draft) => ({ ...draft, name: 'Группа B' }))

    await groupSave.calls[0]!.complete()
    await savingGroup

    const groupSlot = useEditorStore.getState().groups
    expect(groupSlot.draft?.name).toBe('Группа B')
    expect(groupSlot.original?.name).toBe('Группа A')
    expect(groupSlot.dirty).toBe(true)
    expect((await repo.getGroup(GROUP_ID))?.name).toBe('Группа A')

    useEditorStore
      .getState()
      .openScheduleDraft(schedule)
    useEditorStore
      .getState()
      .updateScheduleDraft((draft) => ({ ...draft, name: 'Расписание A' }))
    const scheduleSave = controlledRepository<ScheduleEntity>((entity) =>
      repo.saveSchedule(entity),
    )
    const savingSchedule = useEditorStore
      .getState()
      .saveScheduleDraft({ saveSchedule: scheduleSave.save })
    useEditorStore
      .getState()
      .updateScheduleDraft((draft) => ({ ...draft, name: 'Расписание B' }))

    await scheduleSave.calls[0]!.complete()
    await savingSchedule

    const scheduleSlot = useEditorStore.getState().schedules
    expect(scheduleSlot.draft?.name).toBe('Расписание B')
    expect(scheduleSlot.original?.name).toBe('Расписание A')
    expect(scheduleSlot.dirty).toBe(true)
    expect((await repo.getSchedule(SCHEDULE_ID))?.name).toBe('Расписание A')
  })

  it('перекрывающиеся сохранения сохраняют последнюю завершённую запись как базу', async () => {
    const { repo } = createTestRepository()
    const initial = makeMap()
    await repo.saveMap(initial)
    const controlled = controlledRepository<MapEntity>((map) => repo.saveMap(map))

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const savingA = useEditorStore.getState().saveMapDraft({ saveMap: controlled.save })
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта B' }))
    const savingB = useEditorStore.getState().saveMapDraft({ saveMap: controlled.save })
    expect(controlled.calls.map((call) => call.entity.name)).toEqual(['Карта A', 'Карта B'])

    await controlled.calls[1]!.complete()
    await savingB
    let slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Карта B')
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.dirty).toBe(false)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта B')

    await controlled.calls[0]!.complete()
    await savingA
    slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Карта A')
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.dirty).toBe(true)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')
  })

  it('перекрывающиеся сохранения в порядке запуска не теряют правку до B', async () => {
    const { repo } = createTestRepository()
    const initial = makeMap()
    await repo.saveMap(initial)
    const controlled = controlledRepository<MapEntity>((map) => repo.saveMap(map))

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const savingA = useEditorStore.getState().saveMapDraft({ saveMap: controlled.save })
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта B' }))
    const savingB = useEditorStore.getState().saveMapDraft({ saveMap: controlled.save })

    await controlled.calls[0]!.complete()
    await savingA
    let slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Карта A')
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.dirty).toBe(true)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')

    await controlled.calls[1]!.complete()
    await savingB
    slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Карта B')
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.dirty).toBe(false)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта B')
  })

  it('отмена показанного конфликта не записывает входящий файл после удаления строки', async () => {
    const { db, repo } = createTestRepository()
    const secondDb = createDatabase(db.name)
    databases.push(secondDb)
    const secondRepo = new LocalRepository(secondDb)

    await repo.saveMap(makeMap())
    const incomingJson = serializeExchangeDocument(
      createMapDocument(makeMap({ omitPointIds: [ROOM_POINT_ID] })),
    )
    const conflict = await repo.importJson(incomingJson)
    expect(conflict.status).toBe('conflict')
    if (conflict.status !== 'conflict') return

    useEditorStore.getState().holdImportConflict(conflict)
    await secondRepo.deleteMap(MAP_ID)

    const result = await useEditorStore.getState().resolveImportConflict(repo, 'cancel')
    expect(result?.status).toBe('cancelled')
    expect(useEditorStore.getState().pendingImport).toBeNull()
    expect(await secondRepo.getMap(MAP_ID)).toBeUndefined()
  })

  it('подтверждение устаревшего конфликта возвращает новый и не затирает чужую версию', async () => {
    const { db, repo } = createTestRepository()
    const secondDb = createDatabase(db.name)
    databases.push(secondDb)
    const secondRepo = new LocalRepository(secondDb)

    await repo.saveMap(makeMap())
    const incoming = makeMap()
    incoming.name = 'Входящая карта'
    const incomingJson = serializeExchangeDocument(createMapDocument(incoming))
    const conflict = await repo.importJson(incomingJson)
    expect(conflict.status).toBe('conflict')
    if (conflict.status !== 'conflict') return

    useEditorStore.getState().holdImportConflict(conflict)
    const elsewhere = makeMap()
    elsewhere.name = 'Новое сохранение'
    await secondRepo.saveMap(elsewhere)

    const response = await useEditorStore.getState().resolveImportConflict(repo, 'replace')
    expect(response?.status).toBe('conflict')
    if (response?.status === 'conflict') {
      expect(response.reason).toBe('changed')
      expect(response.existing?.name).toBe('Новое сохранение')
    }
    expect((await secondRepo.getMap(MAP_ID))?.name).toBe('Новое сохранение')
    expect(useEditorStore.getState().pendingImport?.existing?.name).toBe('Новое сохранение')

    const retried = await useEditorStore.getState().resolveImportConflict(repo, 'replace')
    expect(retried?.status).toBe('imported')
    expect((await repo.getMap(MAP_ID))?.name).toBe('Входящая карта')
  })
})
