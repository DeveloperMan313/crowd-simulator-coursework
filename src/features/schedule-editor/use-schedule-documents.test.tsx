import 'fake-indexeddb/auto'
import { StrictMode, type ReactNode } from 'react'
import { act, cleanup, configure, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  GROUP_ID,
  MAP_ID,
  ROOM_POINT_ID,
  START_POINT_ID,
  makeGroup,
  makeMap,
  makeSchedule,
} from '@/test/fixtures'
import { useEditorStore } from '@/state/editorStore'
import { createDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'
import { formatScheduleDocument } from './schedule-document-adapter'
import {
  addBindingForGroup,
  addRecord,
  relinkGroup,
  setBindingStartPoint,
  setRecordDestinationPoint,
  updateRecord,
} from './schedule-operations'
import { useScheduleDocuments } from './use-schedule-documents'

let counter = 0
const databases: ReturnType<typeof createDatabase>[] = []

function createRepo(): LocalRepository {
  counter += 1
  const db = createDatabase(
    `schedule-documents-test-${Date.now()}-${counter}-${Math.random().toString(36).slice(2)}`,
  )
  databases.push(db)
  return new LocalRepository(db)
}

function setup(repository: LocalRepository) {
  return renderHook(() => useScheduleDocuments({ repository }))
}

configure({ asyncUtilTimeout: 8000 })

beforeEach(() => {
  useEditorStore.getState().clearScheduleDraft()
  useEditorStore.getState().clearImportConflict()
})

afterEach(async () => {
  cleanup()
  while (databases.length > 0) {
    const db = databases.pop()!
    try {
      await db.delete()
    } catch {
      db.close()
    }
  }
})

describe('документы расписания поверх Zustand и IndexedDB', () => {
  it('создаёт, явно сохраняет и не пишет в базу до команды сохранения', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loading).toBe(false))

    act(() => {
      result.current.createSchedule({ name: 'Утро', mapId: MAP_ID })
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Утро'))
    const scheduleId = result.current.draft!.id
    expect(result.current.hasUnsavedChanges).toBe(true)
    expect(result.current.draftDirty).toBe(false)
    expect(result.current.autoPeriodSuggestion).toBe(true)
    expect(await repo.getSchedule(scheduleId)).toBeUndefined()

    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => {
        let next = addBindingForGroup(schedule, GROUP_ID, 2)
        next = setBindingStartPoint(next, GROUP_ID, START_POINT_ID)
        next = addRecord(next, 'record-new')
        next = setRecordDestinationPoint(next, 'record-new', ROOM_POINT_ID)
        return next
      })
    })
    await act(async () => {
      await result.current.saveCurrentSchedule()
    })
    await waitFor(() =>
      expect(result.current.notice?.message).toContain('сохранено'),
    )
    const stored = await repo.getSchedule(scheduleId)
    expect(stored?.mapId).toBe(MAP_ID)
    expect(stored?.groupBindings[0]).toMatchObject({
      groupId: GROUP_ID,
      startPointId: START_POINT_ID,
      count: 2,
    })
    expect(stored?.records[0]?.destinationPointId).toBe(ROOM_POINT_ID)
    expect(result.current.hasUnsavedChanges).toBe(false)
    expect(result.current.autoPeriodSuggestion).toBe(false)

    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => ({
        ...schedule,
        name: 'Изменённое',
      }))
    })
    expect(result.current.hasUnsavedChanges).toBe(true)
    expect((await repo.getSchedule(scheduleId))?.name).toBe('Утро')

    act(() => {
      result.current.revertCurrentSchedule()
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Утро'))
    expect(result.current.hasUnsavedChanges).toBe(false)
  }, 20000)

  it('защищает несохранённые правки и проходит конфликт импорта с актуальным снимком', async () => {
    const repo = createRepo()
    const saved = makeSchedule({ id: 'schedule-existing', name: 'Сохранённая' })
    await repo.saveMap(makeMap())
    await repo.saveSchedule(saved)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some((item) => item.id === saved.id),
      ).toBe(true),
    )

    act(() => {
      result.current.openStoredSchedule(saved)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(saved.id))
    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => ({
        ...schedule,
        name: 'Черновик',
      }))
    })
    act(() => {
      result.current.createSchedule({ name: 'Новое', mapId: MAP_ID })
    })
    expect(result.current.pendingReplacement?.kind).toBe('create')
    act(() => {
      result.current.cancelPendingReplacement()
    })
    expect(result.current.draft?.name).toBe('Черновик')

    const incoming = makeSchedule({ id: saved.id, name: 'Из файла' })
    const formatted = formatScheduleDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    act(() => {
      useEditorStore.getState().clearScheduleDraft()
    })
    act(() => {
      result.current.importScheduleJson(formatted.json, formatted.fileName)
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('exists'))
    expect(result.current.pendingImport?.existing?.name).toBe('Сохранённая')
    expect((await repo.getSchedule(saved.id))?.name).toBe('Сохранённая')

    await repo.saveSchedule({ ...saved, name: 'Актуальная версия' })
    await act(async () => {
      await result.current.resolveImportConflict('replace')
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('changed'))
    expect(result.current.pendingImport?.existing?.name).toBe('Актуальная версия')
    expect((await repo.getSchedule(saved.id))?.name).toBe('Актуальная версия')

    await act(async () => {
      await result.current.resolveImportConflict('replace')
    })
    await waitFor(() =>
      expect(result.current.notice?.message).toContain('импортировано'),
    )
    expect(result.current.pendingImport).toBeNull()
    expect(result.current.draft?.name).toBe('Из файла')
    expect((await repo.getSchedule(saved.id))?.name).toBe('Из файла')

    const cancelTarget = makeSchedule({ id: 'schedule-cancel', name: 'Исходная' })
    await repo.saveSchedule(cancelTarget)
    const cancelIncoming = formatScheduleDocument({
      ...cancelTarget,
      name: 'Новая',
    })
    if (!cancelIncoming.ok) return
    act(() => {
      useEditorStore.getState().clearScheduleDraft()
      result.current.importScheduleJson(cancelIncoming.json, cancelIncoming.fileName)
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('exists'))
    await act(async () => {
      await result.current.resolveImportConflict('cancel')
    })
    expect(result.current.pendingImport).toBeNull()
    expect((await repo.getSchedule(cancelTarget.id))?.name).toBe('Исходная')

    act(() => {
      result.current.importScheduleJson(
        JSON.stringify({ kind: 'map', version: 1, data: makeMap() }),
        'map.json',
      )
    })
    expect(result.current.notice?.tone).toBe('error')
    expect(result.current.pendingImport).toBeNull()
  }, 20000)

  it('при смене карты перезаписывает или копирует с новым ID и не пишет до сохранения', async () => {
    const repo = createRepo()
    const map1 = makeMap()
    const map2 = makeMap({ id: 'map-2' })
    await repo.saveMap(map1)
    await repo.saveMap(map2)
    await repo.saveGroup(makeGroup())
    const original = makeSchedule({ id: 'schedule-original' })
    await repo.saveSchedule(original)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some((item) => item.id === original.id),
      ).toBe(true),
    )

    act(() => {
      result.current.openStoredSchedule(original)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(original.id))
    expect(result.current.autoPeriodSuggestion).toBe(false)

    act(() => {
      result.current.requestMapChange(map2.id)
    })
    expect(result.current.pendingMapChange?.mapId).toBe(map2.id)
    act(() => {
      result.current.cancelMapChange()
    })
    expect(result.current.draft?.mapId).toBe(MAP_ID)
    expect(result.current.draft?.records[0]?.destinationPointId).toBe(ROOM_POINT_ID)
    expect((await repo.getSchedule(original.id))?.mapId).toBe(MAP_ID)

    act(() => {
      result.current.requestMapChange(map2.id)
    })
    act(() => {
      result.current.resolveMapChange('overwrite')
    })
    expect(result.current.draft?.id).toBe(original.id)
    expect(result.current.draft?.mapId).toBe(map2.id)
    expect(result.current.draft?.groupBindings[0]?.startPointId).toBe('')
    expect(result.current.draft?.records[0]?.destinationPointId).toBe('')
    expect((await repo.getSchedule(original.id))?.mapId).toBe(MAP_ID)
    expect((await repo.getSchedule(original.id))?.records[0]?.destinationPointId).toBe(
      ROOM_POINT_ID,
    )

    await act(async () => {
      await result.current.saveCurrentSchedule()
    })
    expect(result.current.notice?.tone).toBe('error')
    expect(result.current.notice?.message).toContain('заблокировано')
    expect((await repo.getSchedule(original.id))?.mapId).toBe(MAP_ID)

    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => {
        let next = setBindingStartPoint(schedule, GROUP_ID, START_POINT_ID)
        next = setRecordDestinationPoint(next, 'record-1', ROOM_POINT_ID)
        return next
      })
    })
    await act(async () => {
      await result.current.saveCurrentSchedule()
    })
    expect((await repo.getSchedule(original.id))?.mapId).toBe(map2.id)

    const copySource = makeSchedule({ id: 'schedule-copy-source' })
    await repo.saveSchedule(copySource)
    await act(async () => {
      await result.current.refreshData()
    })
    act(() => {
      result.current.openStoredSchedule(copySource)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(copySource.id))
    act(() => {
      result.current.requestMapChange(map2.id)
    })
    act(() => {
      result.current.resolveMapChange('copy')
    })
    const copyId = result.current.draft!.id
    expect(copyId).not.toBe(copySource.id)
    expect(result.current.draft?.mapId).toBe(map2.id)
    expect(result.current.draft?.groupBindings[0]?.startPointId).toBe('')
    expect(result.current.draft?.records[0]?.destinationPointId).toBe('')
    expect(result.current.autoPeriodSuggestion).toBe(false)
    expect(result.current.hasUnsavedChanges).toBe(true)
    expect(await repo.getSchedule(copyId)).toBeUndefined()
    const sourceAfter = await repo.getSchedule(copySource.id)
    expect(sourceAfter?.mapId).toBe(MAP_ID)
    expect(sourceAfter?.records[0]?.destinationPointId).toBe(ROOM_POINT_ID)

    await act(async () => {
      await result.current.saveCurrentSchedule()
    })
    expect(result.current.notice?.tone).toBe('error')
    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => {
        let next = setBindingStartPoint(schedule, GROUP_ID, START_POINT_ID)
        next = setRecordDestinationPoint(next, 'record-1', ROOM_POINT_ID)
        return next
      })
    })
    await act(async () => {
      await result.current.saveCurrentSchedule()
    })
    if (result.current.notice?.tone === 'error') {
      // copySource has id schedule-copy-source, its record id still record-1
      throw new Error(result.current.notice.message)
    }
    expect((await repo.getSchedule(copyId))?.mapId).toBe(map2.id)
    expect((await repo.getSchedule(copySource.id))?.mapId).toBe(MAP_ID)
  }, 20000)

  it('импортирует структурно корректное расписание с неразрешимыми ссылками и позволяет их исправить', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const incoming = makeSchedule({
      id: 'schedule-unresolved',
      groupId: 'missing-group',
      startPointId: 'missing-start',
      destinationPointId: 'missing-room',
    })
    const formatted = formatScheduleDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      result.current.importScheduleJson(formatted.json, formatted.fileName)
    })
    await waitFor(() =>
      expect(result.current.draft?.id).toBe('schedule-unresolved'),
    )
    expect(result.current.notice?.tone).toBe('warning')
    expect(result.current.notice?.diagnostics?.length).toBeGreaterThan(0)
    expect(await repo.getSchedule('schedule-unresolved')).toBeDefined()

    await act(async () => {
      await result.current.saveCurrentSchedule()
    })
    expect(result.current.notice?.tone).toBe('error')
    expect(result.current.notice?.message).toContain('заблокировано')

    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => {
        let next = relinkGroup(schedule, 'missing-group', GROUP_ID)
        next = setBindingStartPoint(next, GROUP_ID, START_POINT_ID)
        next = updateRecord(next, 'record-1', (record) => ({
          ...record,
          destinationPointId: ROOM_POINT_ID,
        }))
        return next
      })
    })
    await act(async () => {
      await result.current.saveCurrentSchedule()
    })
    expect(result.current.notice?.message).toContain('сохранено')
    const stored = await repo.getSchedule('schedule-unresolved')
    expect(stored?.groupBindings[0]?.groupId).toBe(GROUP_ID)
    expect(stored?.records[0]?.destinationPointId).toBe(ROOM_POINT_ID)
  }, 20000)

  it('не заменяет более новый черновик запоздалым результатом импорта', async () => {
    const repo = createRepo()
    const incoming = makeSchedule({ id: 'schedule-late', name: 'Из файла' })
    const formatted = formatScheduleDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const originalImport = repo.importDocument.bind(repo)
    let releaseImport!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseImport = resolve
    })
    vi.spyOn(repo, 'importDocument').mockImplementationOnce(
      async (document, options) => {
        const result = await originalImport(document, options)
        await gate
        return result
      },
    )

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      result.current.importScheduleJson(formatted.json, formatted.fileName)
    })
    await waitFor(async () => {
      expect(await repo.getSchedule('schedule-late')).toBeDefined()
    })

    act(() => {
      result.current.createSchedule({ name: 'Новый черновик', mapId: MAP_ID })
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Новый черновик'))
    const newerId = result.current.draft!.id

    await act(async () => {
      releaseImport()
      await Promise.resolve()
    })
    await waitFor(() => expect(result.current.busy).toBe(false))
    expect(result.current.draft?.id).toBe(newerId)
    expect(result.current.draft?.name).toBe('Новый черновик')
    expect(result.current.notice?.message).toContain('Создано расписание')
    expect(result.current.notice?.message).not.toContain('импортировано')
    expect(await repo.getSchedule('schedule-late')).toBeDefined()
  }, 20000)

  it('фиксирует снимок сохранения до первого await и не теряет последующие правки', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const saved = makeSchedule({ id: 'schedule-save-snapshot', name: 'Оригинал' })
    await repo.saveSchedule(saved)
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      result.current.openStoredSchedule(saved)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(saved.id))
    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => ({
        ...schedule,
        name: 'Снимок в момент команды',
      }))
    })

    const originalReadMaps = repo.readMaps.bind(repo)
    let releaseReads!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseReads = resolve
    })
    vi.spyOn(repo, 'readMaps').mockImplementationOnce(async () => {
      const value = await originalReadMaps()
      await gate
      return value
    })

    let savePromise!: Promise<boolean>
    act(() => {
      savePromise = result.current.saveCurrentSchedule()
    })
    await waitFor(() => expect(repo.readMaps).toHaveBeenCalled())
    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => ({
        ...schedule,
        name: 'Следующая несохранённая правка',
      }))
    })
    releaseReads()
    await act(async () => {
      expect(await savePromise).toBe(true)
    })
    await waitFor(() =>
      expect(result.current.notice?.message).toContain('сохранено'),
    )
    expect((await repo.getSchedule(saved.id))?.name).toBe(
      'Снимок в момент команды',
    )
    expect(result.current.draft?.name).toBe('Следующая несохранённая правка')
    expect(result.current.draftDirty).toBe(true)
    expect(result.current.hasUnsavedChanges).toBe(true)

    act(() => {
      result.current.revertCurrentSchedule()
    })
    expect(result.current.draft?.name).toBe('Снимок в момент команды')
    expect(result.current.draftDirty).toBe(false)
  }, 20000)

  it('валидирует снимок на момент клика, даже если ссылку исправили во время чтения', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const saved = makeSchedule({
      id: 'schedule-save-invalid-snapshot',
      destinationPointId: 'missing-room',
    })
    await repo.saveSchedule(saved)
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      result.current.openStoredSchedule(saved)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(saved.id))

    const originalReadMaps = repo.readMaps.bind(repo)
    let releaseReads!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseReads = resolve
    })
    vi.spyOn(repo, 'readMaps').mockImplementationOnce(async () => {
      const value = await originalReadMaps()
      await gate
      return value
    })

    let savePromise!: Promise<boolean>
    act(() => {
      savePromise = result.current.saveCurrentSchedule()
    })
    await waitFor(() => expect(repo.readMaps).toHaveBeenCalled())
    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => ({
        ...schedule,
        records: schedule.records.map((record) => ({
          ...record,
          destinationPointId: ROOM_POINT_ID,
        })),
      }))
    })
    releaseReads()
    await act(async () => {
      expect(await savePromise).toBe(false)
    })
    expect(result.current.notice?.tone).toBe('error')
    expect(result.current.notice?.message).toContain('заблокировано')
    expect((await repo.getSchedule(saved.id))?.records[0]?.destinationPointId).toBe(
      'missing-room',
    )
    expect(result.current.draft?.records[0]?.destinationPointId).toBe(
      ROOM_POINT_ID,
    )
  }, 20000)

  it('при поздней замене того же ID сохраняет живую правку и актуализирует базу отката', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const stored = makeSchedule({
      id: 'schedule-late-same-id',
      name: 'Оригинал',
    })
    await repo.saveSchedule(stored)
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      result.current.openStoredSchedule(stored)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(stored.id))

    const incoming = makeSchedule({
      id: stored.id,
      name: 'Новая сохранённая версия из файла',
    })
    const formatted = formatScheduleDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return
    act(() => {
      result.current.importScheduleJson(formatted.json, formatted.fileName)
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('exists'))

    const originalImport = repo.importDocument.bind(repo)
    let releaseImport!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseImport = resolve
    })
    vi.spyOn(repo, 'importDocument').mockImplementationOnce(
      async (document, options) => {
        const value = await originalImport(document, options)
        await gate
        return value
      },
    )

    let resolvePromise!: Promise<void>
    act(() => {
      resolvePromise = result.current.resolveImportConflict('replace')
    })
    await waitFor(async () => {
      expect((await repo.getSchedule(stored.id))?.name).toBe(
        'Новая сохранённая версия из файла',
      )
    })
    act(() => {
      useEditorStore.getState().updateScheduleDraft((schedule) => ({
        ...schedule,
        name: 'Локальные правки после подтверждения',
      }))
    })
    releaseImport()
    await act(async () => {
      await resolvePromise
    })
    await waitFor(() =>
      expect(result.current.notice?.message).toContain(
        'более новый черновик не заменён',
      ),
    )
    expect(result.current.draft?.name).toBe(
      'Локальные правки после подтверждения',
    )
    expect((await repo.getSchedule(stored.id))?.name).toBe(
      'Новая сохранённая версия из файла',
    )
    expect(result.current.draftDirty).toBe(true)

    act(() => {
      result.current.revertCurrentSchedule()
    })
    expect(result.current.draft?.name).toBe('Новая сохранённая версия из файла')
    expect(result.current.draftDirty).toBe(false)
    expect(useEditorStore.getState().schedules.original?.name).toBe(
      'Новая сохранённая версия из файла',
    )
  }, 20000)

  it('не актуализирует базу импортом в новом поколении слота того же ID', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const stored = makeSchedule({
      id: 'schedule-reopen-same-id',
      name: 'Оригинал',
    })
    await repo.saveSchedule(stored)
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      result.current.openStoredSchedule(stored)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(stored.id))

    const incoming = makeSchedule({
      id: stored.id,
      name: 'Импортированная версия',
    })
    const formatted = formatScheduleDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return
    act(() => {
      result.current.importScheduleJson(formatted.json, formatted.fileName)
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('exists'))

    const originalImport = repo.importDocument.bind(repo)
    let releaseImport!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseImport = resolve
    })
    vi.spyOn(repo, 'importDocument').mockImplementationOnce(
      async (document, options) => {
        const value = await originalImport(document, options)
        await gate
        return value
      },
    )
    let resolvePromise!: Promise<void>
    act(() => {
      resolvePromise = result.current.resolveImportConflict('replace')
    })
    await waitFor(async () => {
      expect((await repo.getSchedule(stored.id))?.name).toBe(
        'Импортированная версия',
      )
    })

    // Пока импорт в полёте, слот закрывают и заново открывают тот же ID.
    act(() => {
      useEditorStore.getState().clearScheduleDraft()
      useEditorStore.getState().openScheduleDraft(stored)
    })
    releaseImport()
    await act(async () => {
      await resolvePromise
    })
    await waitFor(() =>
      expect(result.current.notice?.message).toContain(
        'более новый черновик не заменён',
      ),
    )
    expect(result.current.draft?.name).toBe('Оригинал')
    expect(useEditorStore.getState().schedules.original?.name).toBe('Оригинал')
    expect(useEditorStore.getState().schedules.dirty).toBe(false)
    expect((await repo.getSchedule(stored.id))?.name).toBe(
      'Импортированная версия',
    )
  }, 20000)

  it('не трогает другой открытый слот при позднем импорте', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const first = makeSchedule({ id: 'schedule-first-slot', name: 'Первый слот' })
    const second = makeSchedule({ id: 'schedule-second-slot', name: 'Второй слот' })
    await repo.saveSchedule(first)
    await repo.saveSchedule(second)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some((item) => item.id === first.id),
      ).toBe(true),
    )
    act(() => {
      result.current.openStoredSchedule(first)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(first.id))

    const formatted = formatScheduleDocument({ ...first, name: 'Из файла' })
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return
    act(() => {
      result.current.importScheduleJson(formatted.json, formatted.fileName)
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('exists'))

    const originalImport = repo.importDocument.bind(repo)
    let releaseImport!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseImport = resolve
    })
    vi.spyOn(repo, 'importDocument').mockImplementationOnce(
      async (document, options) => {
        const value = await originalImport(document, options)
        await gate
        return value
      },
    )
    let resolvePromise!: Promise<void>
    act(() => {
      resolvePromise = result.current.resolveImportConflict('replace')
    })
    await waitFor(async () => {
      expect((await repo.getSchedule(first.id))?.name).toBe('Из файла')
    })
    act(() => {
      result.current.openStoredSchedule(second)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(second.id))
    releaseImport()
    await act(async () => {
      await resolvePromise
    })
    await waitFor(() => expect(result.current.busy).toBe(false))
    expect(result.current.draft?.id).toBe(second.id)
    expect(result.current.draft?.name).toBe('Второй слот')
    expect(useEditorStore.getState().schedules.original?.name).toBe('Второй слот')
    expect((await repo.getSchedule(first.id))?.name).toBe('Из файла')
  }, 20000)

  it('отбрасывает запоздалое обновление списка после Save и открывает актуальную запись из репозитория', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const original = makeSchedule({
      id: 'schedule-stale-refresh',
      name: 'Оригинал',
    })
    await repo.saveSchedule(original)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some(
          (schedule) => schedule.id === original.id,
        ),
      ).toBe(true),
    )
    act(() => {
      result.current.openStoredSchedule(original)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(original.id))
    act(() => {
      useEditorStore.getState().updateScheduleDraft((draft) => ({
        ...draft,
        name: 'Сохранённая версия B',
      }))
    })

    const originalReadSchedules = repo.readSchedules.bind(repo)
    let releaseRefresh!: () => void
    let signalRefreshStarted!: () => void
    const refreshStarted = new Promise<void>((resolve) => {
      signalRefreshStarted = resolve
    })
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    vi.spyOn(repo, 'readSchedules').mockImplementationOnce(async () => {
      const value = await originalReadSchedules()
      signalRefreshStarted()
      await refreshGate
      return value
    })

    let refreshPromise!: Promise<void>
    act(() => {
      refreshPromise = result.current.refreshData()
    })
    await refreshStarted
    let savePromise!: Promise<boolean>
    act(() => {
      savePromise = result.current.saveCurrentSchedule()
    })
    await act(async () => {
      expect(await savePromise).toBe(true)
    })
    expect(
      result.current.storedSchedules.find(
        (schedule) => schedule.id === original.id,
      )?.name,
    ).toBe('Сохранённая версия B')

    releaseRefresh()
    await act(async () => {
      await refreshPromise
    })
    expect(
      result.current.storedSchedules.find(
        (schedule) => schedule.id === original.id,
      )?.name,
    ).toBe('Сохранённая версия B')

    // Даже если UI передал старый снимок строки списка, открывается запись из БД.
    act(() => {
      result.current.openStoredSchedule(original)
    })
    await waitFor(() =>
      expect(result.current.draft?.name).toBe('Сохранённая версия B'),
    )
    expect(result.current.draftDirty).toBe(false)
    expect(result.current.notice?.message).toContain('Сохранённая версия B')
  }, 20000)

  it('не перезаписывает несохранённый ввод и новый слот при запоздалом чтении записи', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const first = makeSchedule({ id: 'schedule-open-a', name: 'Первый' })
    const second = makeSchedule({ id: 'schedule-open-b', name: 'Второй' })
    await repo.saveSchedule(first)
    await repo.saveSchedule(second)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some((item) => item.id === first.id),
      ).toBe(true),
    )
    act(() => {
      result.current.openStoredSchedule(first)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(first.id))

    const originalReadSchedule = repo.readSchedule.bind(repo)
    let releaseRead!: () => void
    let signalReadStarted!: () => void
    const readStarted = new Promise<void>((resolve) => {
      signalReadStarted = resolve
    })
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    vi.spyOn(repo, 'readSchedule').mockImplementationOnce(async (id) => {
      const value = await originalReadSchedule(id)
      signalReadStarted()
      await readGate
      return value
    })

    act(() => {
      result.current.openStoredSchedule(second)
    })
    await readStarted
    act(() => {
      useEditorStore.getState().updateScheduleDraft((draft) => ({
        ...draft,
        name: 'Правка во время чтения',
      }))
    })
    releaseRead()
    await waitFor(() =>
      expect(result.current.notice?.message).toContain(
        'изменился во время чтения',
      ),
    )
    expect(result.current.draft?.id).toBe(first.id)
    expect(result.current.draft?.name).toBe('Правка во время чтения')
    expect(result.current.draftDirty).toBe(true)

    act(() => {
      result.current.revertCurrentSchedule()
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Первый'))

    // Смена слота во время чтения также сохраняет более новый слот.
    let releaseSlotRead!: () => void
    let signalSlotReadStarted!: () => void
    const slotReadStarted = new Promise<void>((resolve) => {
      signalSlotReadStarted = resolve
    })
    const slotGate = new Promise<void>((resolve) => {
      releaseSlotRead = resolve
    })
    vi.spyOn(repo, 'readSchedule').mockImplementationOnce(async (id) => {
      const value = await originalReadSchedule(id)
      signalSlotReadStarted()
      await slotGate
      return value
    })
    act(() => {
      result.current.openStoredSchedule(second)
    })
    await slotReadStarted
    act(() => {
      result.current.createSchedule({ name: 'Новый слот', mapId: MAP_ID })
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Новый слот'))
    const newerId = result.current.draft!.id
    releaseSlotRead()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(result.current.draft?.id).toBe(newerId)
    expect(result.current.draft?.name).toBe('Новый слот')
    expect(result.current.notice?.message).toContain('Создано расписание')
  }, 20000)

  it('сообщает об удалённой записи при открытии и убирает её из списка', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const removed = makeSchedule({
      id: 'schedule-deleted-open',
      name: 'Удаляемое',
    })
    await repo.saveSchedule(removed)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some(
          (schedule) => schedule.id === removed.id,
        ),
      ).toBe(true),
    )
    await repo.deleteSchedule(removed.id)
    act(() => {
      result.current.openStoredSchedule(removed)
    })
    await waitFor(() =>
      expect(result.current.notice?.message).toContain('удалено или не найдено'),
    )
    expect(result.current.notice?.tone).toBe('error')
    expect(result.current.draft).toBeNull()
    expect(
      result.current.storedSchedules.some(
        (schedule) => schedule.id === removed.id,
      ),
    ).toBe(false)
  }, 20000)

  it('не открывает запись от устаревшего запроса, если уже открыт более новый слот', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const first = makeSchedule({ id: 'schedule-order-b', name: 'Запоздалый' })
    const second = makeSchedule({ id: 'schedule-order-c', name: 'Новый' })
    await repo.saveSchedule(first)
    await repo.saveSchedule(second)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some((item) => item.id === first.id),
      ).toBe(true),
    )

    const originalReadSchedule = repo.readSchedule.bind(repo)
    let releaseFirst!: () => void
    let signalFirstStarted!: () => void
    const firstStarted = new Promise<void>((resolve) => {
      signalFirstStarted = resolve
    })
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    vi.spyOn(repo, 'readSchedule').mockImplementationOnce(async (id) => {
      const value = await originalReadSchedule(id)
      signalFirstStarted()
      await firstGate
      return value
    })
    act(() => {
      result.current.openStoredSchedule(first)
    })
    await firstStarted
    act(() => {
      result.current.openStoredSchedule(second)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(second.id))
    releaseFirst()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(result.current.draft?.id).toBe(second.id)
    expect(result.current.draft?.name).toBe('Новый')
  }, 20000)

  it('не применяет старое открытие после начала более нового Save, даже до завершения записи', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const schedule = makeSchedule({
      id: 'schedule-open-vs-save',
      name: 'Оригинал',
      experiment: { start: '2026-03-04T00:00', end: '2026-03-05T00:00' },
    })
    await repo.saveSchedule(schedule)
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      result.current.openStoredSchedule(schedule)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(schedule.id))
    act(() => {
      useEditorStore.getState().updateScheduleDraft((draft) => ({
        ...draft,
        experiment: { ...draft.experiment, end: '2026-03-05T05:30' },
      }))
    })
    expect(result.current.draftDirty).toBe(true)

    const originalReadSchedule = repo.readSchedule.bind(repo)
    let releaseOpen!: () => void
    let signalOpenStarted!: () => void
    const openStarted = new Promise<void>((resolve) => {
      signalOpenStarted = resolve
    })
    const openGate = new Promise<void>((resolve) => {
      releaseOpen = resolve
    })
    vi.spyOn(repo, 'readSchedule').mockImplementationOnce(async (id) => {
      const value = await originalReadSchedule(id)
      signalOpenStarted()
      await openGate
      return value
    })
    const originalReadMaps = repo.readMaps.bind(repo)
    let releaseSaveReads!: () => void
    let signalSaveStarted!: () => void
    const saveStarted = new Promise<void>((resolve) => {
      signalSaveStarted = resolve
    })
    const saveGate = new Promise<void>((resolve) => {
      releaseSaveReads = resolve
    })
    vi.spyOn(repo, 'readMaps').mockImplementationOnce(async () => {
      const value = await originalReadMaps()
      signalSaveStarted()
      await saveGate
      return value
    })

    act(() => {
      result.current.openStoredSchedule(schedule)
    })
    expect(result.current.pendingReplacement).not.toBeNull()
    act(() => {
      result.current.confirmPendingReplacement()
    })
    await openStarted

    let savePromise!: Promise<boolean>
    act(() => {
      savePromise = result.current.saveCurrentSchedule()
    })
    await saveStarted
    releaseOpen()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(result.current.draft?.experiment.end).toBe('2026-03-05T05:30')
    expect(result.current.draftDirty).toBe(true)
    releaseSaveReads()
    await act(async () => {
      expect(await savePromise).toBe(true)
    })
    await waitFor(() =>
      expect(result.current.notice?.message).toContain('сохранено в IndexedDB'),
    )
    expect(result.current.draft?.experiment.end).toBe('2026-03-05T05:30')
    expect(result.current.draftDirty).toBe(false)
    expect((await repo.getSchedule(schedule.id))?.experiment.end).toBe(
      '2026-03-05T05:30',
    )

    await act(async () => {
      expect(await result.current.saveCurrentSchedule()).toBe(true)
    })
    expect((await repo.getSchedule(schedule.id))?.experiment.end).toBe(
      '2026-03-05T05:30',
    )
  }, 20000)

  it('не применяет старое открытие после размонтирования и не отменяет новый запрос B', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const first = makeSchedule({ id: 'schedule-old-a', name: 'Старое A' })
    const second = makeSchedule({ id: 'schedule-new-b', name: 'Новое B' })
    await repo.saveSchedule(first)
    await repo.saveSchedule(second)

    const originalReadSchedule = repo.readSchedule.bind(repo)
    let releaseA!: () => void
    let signalAStarted!: () => void
    const aStarted = new Promise<void>((resolve) => {
      signalAStarted = resolve
    })
    const aGate = new Promise<void>((resolve) => {
      releaseA = resolve
    })
    let releaseB!: () => void
    let signalBStarted!: () => void
    const bStarted = new Promise<void>((resolve) => {
      signalBStarted = resolve
    })
    const bGate = new Promise<void>((resolve) => {
      releaseB = resolve
    })
    vi.spyOn(repo, 'readSchedule').mockImplementation(async (id) => {
      const value = await originalReadSchedule(id)
      if (id === first.id) {
        signalAStarted()
        await aGate
      } else if (id === second.id) {
        signalBStarted()
        await bGate
      }
      return value
    })

    const firstHook = renderHook(() =>
      useScheduleDocuments({ repository: repo }),
    )
    await waitFor(() =>
      expect(
        firstHook.result.current.storedSchedules.some(
          (item) => item.id === first.id,
        ),
      ).toBe(true),
    )
    act(() => {
      firstHook.result.current.openStoredSchedule(first)
    })
    await aStarted
    firstHook.unmount()

    const secondHook = renderHook(() =>
      useScheduleDocuments({ repository: repo }),
    )
    await waitFor(() =>
      expect(
        secondHook.result.current.storedSchedules.some(
          (item) => item.id === second.id,
        ),
      ).toBe(true),
    )
    act(() => {
      secondHook.result.current.openStoredSchedule(second)
    })
    await bStarted
    releaseA()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(useEditorStore.getState().schedules.draft).toBeNull()
    releaseB()
    await waitFor(() =>
      expect(secondHook.result.current.draft?.id).toBe(second.id),
    )
    expect(secondHook.result.current.draft?.name).toBe('Новое B')
    expect(secondHook.result.current.notice?.message).toContain(
      'Открыто расписание «Новое B»',
    )
  }, 20000)

  it('корректно переживает StrictMode-перемонтирование эффектов', async () => {
    const repo = createRepo()
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const schedule = makeSchedule({
      id: 'schedule-strict-mode',
      name: 'Строгий режим',
    })
    await repo.saveSchedule(schedule)
    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>{children}</StrictMode>
    )
    const { result } = renderHook(
      () => useScheduleDocuments({ repository: repo }),
      { wrapper },
    )
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some(
          (item) => item.id === schedule.id,
        ),
      ).toBe(true),
    )
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      result.current.openStoredSchedule(schedule)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(schedule.id))
    expect(result.current.notice?.message).toContain('Открыто расписание')
  }, 20000)

  it('блокирует сохранение, если точка карты исчезла после открытия', async () => {
    const repo = createRepo()
    const map = makeMap()
    await repo.saveMap(map)
    await repo.saveGroup(makeGroup())
    const saved = makeSchedule({ id: 'schedule-point-removed' })
    await repo.saveSchedule(saved)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(
        result.current.storedSchedules.some((item) => item.id === saved.id),
      ).toBe(true),
    )
    act(() => {
      result.current.openStoredSchedule(saved)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(saved.id))

    await repo.saveMap({
      ...map,
      points: map.points.filter((point) => point.id !== ROOM_POINT_ID),
    })
    await act(async () => {
      await result.current.saveCurrentSchedule()
    })
    expect(result.current.notice?.tone).toBe('error')
    expect(result.current.notice?.message).toContain('заблокировано')
    expect(result.current.notice?.diagnostics?.some(
      (diagnostic) => diagnostic.code === 'MISSING_DESTINATION_POINT',
    )).toBe(true)
    expect((await repo.getSchedule(saved.id))?.records[0]?.destinationPointId).toBe(
      ROOM_POINT_ID,
    )
  }, 20000)
})
