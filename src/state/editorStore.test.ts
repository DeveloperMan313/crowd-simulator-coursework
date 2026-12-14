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
import {
  LocalRepository,
  type ImportConflict,
  type ImportResult,
} from '@/storage/repository'
import { useEditorStore, type ScheduleSavePreparation } from './editorStore'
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
  const waiters: Array<{ target: number; resolve: () => void }> = []
  return {
    calls,
    waitForCalls: (target: number) => {
      if (calls.length >= target) return Promise.resolve()
      return new Promise<void>((resolve) => {
        waiters.push({ target, resolve })
      })
    },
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
      for (let index = waiters.length - 1; index >= 0; index -= 1) {
        const waiter = waiters[index]!
        if (calls.length >= waiter.target) {
          waiters.splice(index, 1)
          waiter.resolve()
        }
      }
      return promise
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function makeConflict(id: string, version: string): ImportConflict {
  const existing = { ...makeMap({ id }), name: version }
  return {
    status: 'conflict',
    id,
    kind: 'map',
    document: createMapDocument({ ...existing, name: `Входящая ${id}` }),
    existing,
    reason: 'exists',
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

  it('очередь сохраняет B после задержанного подтверждения A и revert возвращает B', async () => {
    const { repo } = createTestRepository()
    const initial = await repo.saveMap(makeMap())
    const committedA = deferred<MapEntity>()
    const ackA = deferred<void>()
    const invoked: string[] = []
    const delayedAck = {
      saveMap: async (map: MapEntity) => {
        invoked.push(map.name)
        if (map.name === 'Карта A') {
          const saved = await repo.saveMap(map)
          committedA.resolve(saved)
          await ackA.promise
          return saved
        }
        return repo.saveMap(map)
      },
    }

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const savingA = useEditorStore.getState().saveMapDraft(delayedAck)
    await committedA.promise
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')

    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта B' }))
    const savingB = useEditorStore.getState().saveMapDraft(delayedAck)
    expect(invoked).toEqual(['Карта A'])

    ackA.resolve()
    await savingA
    expect((await savingB).status).toBe('saved')
    expect(invoked).toEqual(['Карта A', 'Карта B'])
    let slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Карта B')
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.dirty).toBe(false)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта B')

    useEditorStore.getState().revertMapDraft()
    slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Карта B')
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.dirty).toBe(false)
  })

  it('ошибка второго сохранения не откатывает базу первого', async () => {
    const { repo } = createTestRepository()
    const initial = await repo.saveMap(makeMap())
    const committedA = deferred<MapEntity>()
    const ackA = deferred<void>()
    const failingSecondSave = {
      saveMap: (map: MapEntity) => {
        if (map.name === 'Карта A') {
          return (async () => {
            const saved = await repo.saveMap(map)
            committedA.resolve(saved)
            await ackA.promise
            return saved
          })()
        }
        if (map.name === 'Карта B') {
          return Promise.reject(new Error('Вторая запись не удалась'))
        }
        return repo.saveMap(map)
      },
    }

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const savingA = useEditorStore.getState().saveMapDraft(failingSecondSave)
    await committedA.promise

    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта B' }))
    const savingB = useEditorStore.getState().saveMapDraft(failingSecondSave)

    ackA.resolve()
    await savingA
    await expect(savingB).rejects.toThrow('Вторая запись не удалась')
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')
    const slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Карта A')
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.dirty).toBe(true)

    useEditorStore.getState().revertMapDraft()
    expect(useEditorStore.getState().maps.draft?.name).toBe('Карта A')
    expect(useEditorStore.getState().maps.dirty).toBe(false)
  })

  it('ошибка первого сохранения не блокирует следующую запись того же документа', async () => {
    const { repo } = createTestRepository()
    const initial = await repo.saveMap(makeMap())
    const firstAttempt = deferred<MapEntity>()
    const invoked: string[] = []
    const adapter = {
      saveMap: (map: MapEntity) => {
        invoked.push(map.name)
        if (map.name === 'Карта A') return firstAttempt.promise
        return repo.saveMap(map)
      },
    }

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const savingA = useEditorStore.getState().saveMapDraft(adapter)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта B' }))
    const savingB = useEditorStore.getState().saveMapDraft(adapter)
    expect(invoked).toEqual(['Карта A'])

    firstAttempt.reject(new Error('Первая запись не удалась'))
    await expect(savingA).rejects.toThrow('Первая запись не удалась')
    expect((await savingB).status).toBe('saved')
    expect(invoked).toEqual(['Карта A', 'Карта B'])
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта B')
    expect(useEditorStore.getState().maps).toMatchObject({
      original: { name: 'Карта B' },
      draft: { name: 'Карта B' },
      dirty: false,
    })
  })

  it('сохранения разных документов не блокируют друг друга', async () => {
    const { repo } = createTestRepository()
    const mapOne = makeMap()
    const mapTwo = makeMap({ id: 'map-2' })
    await repo.saveMap(mapOne)
    await repo.saveMap(mapTwo)
    const gate = deferred<void>()
    const invoked: string[] = []
    const adapter = {
      saveMap: async (map: MapEntity) => {
        invoked.push(`${map.id}:${map.name}`)
        if (map.id === MAP_ID) await gate.promise
        return repo.saveMap(map)
      },
    }

    useEditorStore.getState().openMapDraft(mapOne)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Первая A' }))
    const savingOne = useEditorStore.getState().saveMapDraft(adapter)

    useEditorStore.getState().openMapDraft(mapTwo)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Вторая B' }))
    const savingTwo = useEditorStore.getState().saveMapDraft(adapter)
    expect(invoked).toEqual([`${MAP_ID}:Первая A`, 'map-2:Вторая B'])

    expect((await savingTwo).status).toBe('saved')
    expect((await repo.getMap('map-2'))?.name).toBe('Вторая B')
    expect(useEditorStore.getState().maps).toMatchObject({
      original: { name: 'Вторая B' },
      draft: { name: 'Вторая B' },
      dirty: false,
    })

    gate.resolve()
    await savingOne
    expect((await repo.getMap(MAP_ID))?.name).toBe('Первая A')
    expect(useEditorStore.getState().maps).toMatchObject({
      original: { name: 'Вторая B' },
      draft: { name: 'Вторая B' },
      dirty: false,
    })
  })

  it('сериализует записи одного документа через разные экземпляры репозитория', async () => {
    const { db, repo } = createTestRepository()
    const secondDb = createDatabase(db.name)
    databases.push(secondDb)
    const secondRepo = new LocalRepository(secondDb)
    const initial = await repo.saveMap(makeMap())
    const gate = deferred<void>()
    const invoked: string[] = []
    const firstAdapter = {
      saveMap: async (map: MapEntity) => {
        invoked.push(`первый:${map.name}`)
        await gate.promise
        return repo.saveMap(map)
      },
    }
    const secondAdapter = {
      saveMap: async (map: MapEntity) => {
        invoked.push(`второй:${map.name}`)
        return secondRepo.saveMap(map)
      },
    }

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const savingA = useEditorStore.getState().saveMapDraft(firstAdapter)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта B' }))
    const savingB = useEditorStore.getState().saveMapDraft(secondAdapter)
    expect(invoked).toEqual(['первый:Карта A'])

    gate.resolve()
    await Promise.all([savingA, savingB])
    expect(invoked).toEqual(['первый:Карта A', 'второй:Карта B'])
    expect((await secondRepo.getMap(MAP_ID))?.name).toBe('Карта B')
    expect(useEditorStore.getState().maps).toMatchObject({
      original: { name: 'Карта B' },
      draft: { name: 'Карта B' },
      dirty: false,
    })
  })

  it('очередь сохраняет B группы и расписания после ответа A', async () => {
    const group = makeGroup()
    const schedule = makeSchedule()
    const groupA = deferred<GroupEntity>()
    const groupB = deferred<GroupEntity>()
    const scheduleA = deferred<ScheduleEntity>()
    const scheduleB = deferred<ScheduleEntity>()
    const groupInvoked: string[] = []
    const scheduleInvoked: string[] = []

    useEditorStore.getState().openGroupDraft(group)
    useEditorStore.getState().openScheduleDraft(schedule)
    useEditorStore.getState().updateGroupDraft((draft) => ({ ...draft, name: 'Группа A' }))
    useEditorStore
      .getState()
      .updateScheduleDraft((draft) => ({ ...draft, name: 'Расписание A' }))
    const savingGroupA = useEditorStore.getState().saveGroupDraft({
      saveGroup: (entity) => {
        groupInvoked.push(entity.name)
        return groupA.promise
      },
    })
    const savingScheduleA = useEditorStore.getState().saveScheduleDraft({
      saveSchedule: (entity) => {
        scheduleInvoked.push(entity.name)
        return scheduleA.promise
      },
    })

    useEditorStore.getState().updateGroupDraft((draft) => ({ ...draft, name: 'Группа B' }))
    useEditorStore
      .getState()
      .updateScheduleDraft((draft) => ({ ...draft, name: 'Расписание B' }))
    const savingGroupB = useEditorStore.getState().saveGroupDraft({
      saveGroup: (entity) => {
        groupInvoked.push(entity.name)
        return groupB.promise
      },
    })
    const savingScheduleB = useEditorStore.getState().saveScheduleDraft({
      saveSchedule: (entity) => {
        scheduleInvoked.push(entity.name)
        return scheduleB.promise
      },
    })
    expect(groupInvoked).toEqual(['Группа A'])
    expect(scheduleInvoked).toEqual(['Расписание A'])

    groupA.resolve({ ...group, name: 'Группа A' })
    scheduleA.resolve({ ...schedule, name: 'Расписание A' })
    await savingGroupA
    await savingScheduleA
    expect(useEditorStore.getState().groups).toMatchObject({
      original: { name: 'Группа A' },
      draft: { name: 'Группа B' },
      dirty: true,
    })
    expect(useEditorStore.getState().schedules).toMatchObject({
      original: { name: 'Расписание A' },
      draft: { name: 'Расписание B' },
      dirty: true,
    })

    groupB.resolve({ ...group, name: 'Группа B' })
    scheduleB.resolve({ ...schedule, name: 'Расписание B' })
    await savingGroupB
    await savingScheduleB
    expect(groupInvoked).toEqual(['Группа A', 'Группа B'])
    expect(scheduleInvoked).toEqual(['Расписание A', 'Расписание B'])
    expect(useEditorStore.getState().groups).toMatchObject({
      original: { name: 'Группа B' },
      draft: { name: 'Группа B' },
      dirty: false,
    })
    expect(useEditorStore.getState().schedules).toMatchObject({
      original: { name: 'Расписание B' },
      draft: { name: 'Расписание B' },
      dirty: false,
    })
  })

  it('принимает нормализованное имя после записи без поздних правок', async () => {
    const { repo } = createTestRepository()
    const initial = makeMap()
    const group = makeGroup()
    const schedule = makeSchedule()
    await repo.saveMap(initial)
    await repo.saveGroup(group)
    await repo.saveSchedule(schedule)

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().openGroupDraft(group)
    useEditorStore.getState().openScheduleDraft(schedule)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: '  Карта A  ' }))
    useEditorStore.getState().updateGroupDraft((draft) => ({ ...draft, name: '  Группа A  ' }))
    useEditorStore
      .getState()
      .updateScheduleDraft((draft) => ({ ...draft, name: '  Расписание A  ' }))

    expect((await useEditorStore.getState().saveMapDraft(repo)).status).toBe('saved')
    expect((await useEditorStore.getState().saveGroupDraft(repo)).status).toBe('saved')
    expect((await useEditorStore.getState().saveScheduleDraft(repo)).status).toBe('saved')

    expect(useEditorStore.getState().maps).toMatchObject({
      original: { name: 'Карта A' },
      draft: { name: 'Карта A' },
      dirty: false,
    })
    expect(useEditorStore.getState().groups).toMatchObject({
      original: { name: 'Группа A' },
      draft: { name: 'Группа A' },
      dirty: false,
    })
    expect(useEditorStore.getState().schedules).toMatchObject({
      original: { name: 'Расписание A' },
      draft: { name: 'Расписание A' },
      dirty: false,
    })
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')
    expect((await repo.getGroup(GROUP_ID))?.name).toBe('Группа A')
    expect((await repo.getSchedule(SCHEDULE_ID))?.name).toBe('Расписание A')
  })

  it('пробелы, введённые после начала записи, остаются несохранённой правкой', async () => {
    const { repo } = createTestRepository()
    const initial = makeMap()
    await repo.saveMap(initial)
    const controlled = controlledRepository<MapEntity>((map) => repo.saveMap(map))

    useEditorStore.getState().openMapDraft(initial)
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: 'Карта A' }))
    const saving = useEditorStore.getState().saveMapDraft({ saveMap: controlled.save })
    useEditorStore.getState().updateMapDraft((draft) => ({ ...draft, name: '  Карта A  ' }))

    await controlled.calls[0]!.complete()
    await saving

    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')
    expect(useEditorStore.getState().maps).toMatchObject({
      original: { name: 'Карта A' },
      draft: { name: '  Карта A  ' },
      dirty: true,
    })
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
    expect(controlled.calls.map((call) => call.entity.name)).toEqual(['Карта A'])

    await controlled.calls[0]!.complete()
    await savingA
    let slot = useEditorStore.getState().maps
    expect(slot.original?.name).toBe('Карта A')
    expect(slot.draft?.name).toBe('Карта B')
    expect(slot.dirty).toBe(true)
    expect((await repo.getMap(MAP_ID))?.name).toBe('Карта A')

    await controlled.waitForCalls(2)
    expect(controlled.calls.map((call) => call.entity.name)).toEqual(['Карта A', 'Карта B'])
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

  it('передаёт явный null при подтверждении отсутствующей записи', async () => {
    const x = makeConflict('map-x', 'before')
    const deleted: ImportConflict = { ...x, existing: null, reason: 'deleted' }
    const received: unknown[] = []
    const adapter: Pick<LocalRepository, 'importDocument'> = {
      importDocument: async (_document, options = {}) => {
        received.push({ ...options })
        if (received.length === 1) return deleted
        return {
          status: 'imported',
          document: x.document,
          entity: makeMap({ id: x.id }),
          diagnostics: [],
        }
      },
    }

    useEditorStore.getState().holdImportConflict(x)
    expect(await useEditorStore.getState().resolveImportConflict(adapter, 'replace')).toBe(
      deleted,
    )
    expect(received[0]).toEqual({ conflict: 'replace', expectedExisting: x.existing })
    expect(useEditorStore.getState().pendingImport).toBe(deleted)

    expect(
      (await useEditorStore.getState().resolveImportConflict(adapter, 'replace'))?.status,
    ).toBe('imported')
    expect(received[1]).toEqual({ conflict: 'replace', expectedExisting: null })
    expect(useEditorStore.getState().pendingImport).toBeNull()
  })

  it.each(['hold-Y', 'clear'] as const)(
    'поздний конфликт X не отменяет действие %s',
    async (action) => {
      const x = makeConflict('map-1', 'old')
      const y = makeConflict('later-map', 'new')
      const response = deferred<ImportResult>()
      useEditorStore.getState().holdImportConflict(x)
      const resolving = useEditorStore.getState().resolveImportConflict(
        { importDocument: () => response.promise },
        'replace',
      )
      if (action === 'hold-Y') useEditorStore.getState().holdImportConflict(y)
      else useEditorStore.getState().clearImportConflict()

      const late: ImportConflict = {
        ...x,
        reason: 'changed',
        existing: { ...makeMap({ id: x.id }), name: 'changed' },
      }
      response.resolve(late)
      expect(await resolving).toBe(late)
      expect(useEditorStore.getState().pendingImport).toBe(action === 'hold-Y' ? y : null)
    },
  )

  it('поздний conflict/changed map-1 не заменяет уже показанный later-map', async () => {
    const { repo } = createTestRepository()
    await repo.saveMap({ ...makeMap(), name: 'A shown' })
    await repo.saveMap({ ...makeMap({ id: 'later-map' }), name: 'Q shown' })

    const earlierIncoming = serializeExchangeDocument(
      createMapDocument({ ...makeMap(), name: 'X incoming' }),
    )
    const earlier = await repo.importJson(earlierIncoming)
    expect(earlier.status).toBe('conflict')
    if (earlier.status !== 'conflict') return
    useEditorStore.getState().holdImportConflict(earlier)

    await repo.saveMap({ ...makeMap(), name: 'B elsewhere' })
    const later = await repo.importJson(
      serializeExchangeDocument(
        createMapDocument({ ...makeMap({ id: 'later-map' }), name: 'R coming' }),
      ),
    )
    expect(later.status).toBe('conflict')
    if (later.status !== 'conflict') return

    const release = deferred<void>()
    const adapter: Pick<LocalRepository, 'importDocument'> = {
      importDocument: async (document, options = {}) => {
        const result = await repo.importDocument(document, options)
        await release.promise
        return result
      },
    }
    const resolving = useEditorStore
      .getState()
      .resolveImportConflict(adapter, 'replace')
    useEditorStore.getState().holdImportConflict(later)
    expect(useEditorStore.getState().pendingImport?.id).toBe('later-map')

    release.resolve()
    const resolved = await resolving
    expect(resolved?.status).toBe('conflict')
    if (resolved?.status === 'conflict') {
      expect(resolved.id).toBe(MAP_ID)
      expect(resolved.reason).toBe('changed')
    }
    expect(useEditorStore.getState().pendingImport?.id).toBe('later-map')
    expect((await repo.getMap(MAP_ID))?.name).toBe('B elsewhere')
    expect((await repo.getMap('later-map'))?.name).toBe('Q shown')
  })

  it('ставит снимок расписания в общую очередь до асинхронной проверки и сохраняет порядок A→B', async () => {
    const schedule = makeSchedule()
    const prepareA = deferred<ScheduleSavePreparation>()
    const prepareB = deferred<ScheduleSavePreparation>()
    const saveA = deferred<ScheduleEntity>()
    const saveB = deferred<ScheduleEntity>()
    let signalAStarted!: () => void
    let signalBStarted!: () => void
    const aStarted = new Promise<void>((resolve) => {
      signalAStarted = resolve
    })
    const bStarted = new Promise<void>((resolve) => {
      signalBStarted = resolve
    })
    const invoked: string[] = []

    useEditorStore.getState().openScheduleDraft(schedule)
    useEditorStore.getState().updateScheduleDraft((draft) => ({
      ...draft,
      name: 'Расписание A',
    }))
    const snapshotA = structuredClone(useEditorStore.getState().schedules.draft!)
    const savingA = useEditorStore.getState().saveScheduleDraftSnapshot(
      {
        saveSchedule: (entity) => {
          invoked.push(`save:${entity.name}`)
          signalAStarted()
          return saveA.promise
        },
      },
      snapshotA,
      () => {
        invoked.push('prepare:A')
        return prepareA.promise
      },
    )
    useEditorStore.getState().updateScheduleDraft((draft) => ({
      ...draft,
      name: 'Расписание B',
    }))
    const snapshotB = structuredClone(useEditorStore.getState().schedules.draft!)
    const savingB = useEditorStore.getState().saveScheduleDraftSnapshot(
      {
        saveSchedule: (entity) => {
          invoked.push(`save:${entity.name}`)
          signalBStarted()
          return saveB.promise
        },
      },
      snapshotB,
      () => {
        invoked.push('prepare:B')
        return prepareB.promise
      },
    )
    expect(invoked).toEqual(['prepare:A'])

    prepareA.resolve({ ok: true })
    await aStarted
    expect(invoked).toEqual(['prepare:A', 'save:Расписание A'])
    saveA.resolve({ ...schedule, name: 'Расписание A' })
    await savingA
    for (let attempt = 0; attempt < 10 && !invoked.includes('prepare:B'); attempt += 1) {
      await Promise.resolve()
    }
    expect(invoked).toEqual([
      'prepare:A',
      'save:Расписание A',
      'prepare:B',
    ])
    prepareB.resolve({ ok: true })
    await bStarted
    expect(invoked).toEqual([
      'prepare:A',
      'save:Расписание A',
      'prepare:B',
      'save:Расписание B',
    ])
    saveB.resolve({ ...schedule, name: 'Расписание B' })
    await savingB
    expect(useEditorStore.getState().schedules).toMatchObject({
      original: { name: 'Расписание B' },
      draft: { name: 'Расписание B' },
      dirty: false,
    })
  })

  it('не применяет поздний результат сохранения к новому поколению того же ID', async () => {
    const { repo } = createTestRepository()
    const initial = makeSchedule({ name: 'Оригинал' })
    await repo.saveSchedule(initial)
    const controlled = controlledRepository<ScheduleEntity>((entity) =>
      repo.saveSchedule(entity),
    )
    const snapshot = structuredClone(initial)
    useEditorStore.getState().openScheduleDraft(initial)
    useEditorStore.getState().updateScheduleDraft((draft) => ({
      ...draft,
      name: 'Снимок A',
    }))
    const submitted = structuredClone(useEditorStore.getState().schedules.draft!)
    const saving = useEditorStore.getState().saveScheduleDraftSnapshot(
      { saveSchedule: controlled.save },
      submitted,
      async () => ({ ok: true }),
    )
    await controlled.waitForCalls(1)
    expect(snapshot.name).toBe('Оригинал')

    // Пока запись A в полёте, слот закрывают и заново открывают тот же ID.
    useEditorStore.getState().clearScheduleDraft()
    useEditorStore.getState().openScheduleDraft(initial)
    const newGeneration = useEditorStore.getState().schedulesGeneration
    expect(newGeneration).toBeGreaterThan(0)
    await controlled.calls[0]!.complete()
    await saving

    expect((await repo.getSchedule(initial.id))?.name).toBe('Снимок A')
    expect(useEditorStore.getState().schedules).toMatchObject({
      original: { name: 'Оригинал' },
      draft: { name: 'Оригинал' },
      dirty: false,
    })
  })

  it('синхронизирует базу импорта только для того же поколения слота расписания', () => {
    const initial = makeSchedule({ name: 'Оригинал' })
    const imported = makeSchedule({ name: 'Импорт' })
    useEditorStore.getState().openScheduleDraft(initial)
    const firstGeneration = useEditorStore.getState().schedulesGeneration
    useEditorStore.getState().openScheduleDraft(initial)
    const reopenedGeneration = useEditorStore.getState().schedulesGeneration
    expect(reopenedGeneration).toBeGreaterThan(firstGeneration)
    useEditorStore.getState().updateScheduleDraft((draft) => ({
      ...draft,
      name: 'Живая правка',
    }))

    expect(
      useEditorStore
        .getState()
        .syncScheduleBaseFromImported(imported, firstGeneration),
    ).toBe(false)
    expect(useEditorStore.getState().schedules).toMatchObject({
      original: { name: 'Оригинал' },
      draft: { name: 'Живая правка' },
      dirty: true,
    })

    expect(
      useEditorStore
        .getState()
        .syncScheduleBaseFromImported(imported, reopenedGeneration),
    ).toBe(true)
    expect(useEditorStore.getState().schedules).toMatchObject({
      original: { name: 'Импорт' },
      draft: { name: 'Живая правка' },
      dirty: true,
    })

    useEditorStore.getState().updateScheduleDraft(() => imported)
    expect(
      useEditorStore
        .getState()
        .syncScheduleBaseFromImported(imported, reopenedGeneration),
    ).toBe(true)
    expect(useEditorStore.getState().schedules).toMatchObject({
      original: { name: 'Импорт' },
      draft: { name: 'Импорт' },
      dirty: false,
    })
  })
})
