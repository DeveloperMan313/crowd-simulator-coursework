import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createMapDocument,
  serializeExchangeDocument,
} from '@/models/documents'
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
})
