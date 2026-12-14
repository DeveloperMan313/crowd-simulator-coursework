import 'fake-indexeddb/auto'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMapEditor } from '@/features/map-editor'
import { makeMap } from '@/test/fixtures'
import { useEditorStore } from '@/state/editorStore'
import { createDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'
import { formatMapDocument } from './map-document-adapter'
import { useMapDocuments } from './use-map-documents'

let counter = 0
const databases: ReturnType<typeof createDatabase>[] = []

function createRepo(): LocalRepository {
  counter += 1
  const db = createDatabase(
    `map-documents-test-${Date.now()}-${counter}-${Math.random().toString(36).slice(2)}`,
  )
  databases.push(db)
  return new LocalRepository(db)
}

function setup(repository: LocalRepository) {
  return renderHook(() => {
    const editor = useMapEditor({ attachKeyboard: false })
    const documents = useMapDocuments(editor, { repository })
    return { editor, documents }
  })
}

beforeEach(() => {
  useEditorStore.getState().clearMapDraft()
  useEditorStore.getState().clearGroupDraft()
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

describe('документы карты поверх Zustand и IndexedDB', () => {
  it('создаёт карту, сохраняет её явно и отражает несохранённые изменения', async () => {
    const repo = createRepo()
    const { result } = setup(repo)

    await waitFor(() => expect(result.current.documents.loadingMaps).toBe(false))

    act(() => {
      result.current.documents.createMap({ name: 'Новая', width: 120, height: 80 })
    })
    await waitFor(() => expect(result.current.editor.map?.name).toBe('Новая'))
    expect(result.current.documents.hasUnsavedChanges).toBe(true)
    expect(result.current.editor.dirty).toBe(false)

    await act(async () => {
      await result.current.documents.saveCurrentMap()
    })
    await waitFor(() =>
      expect(result.current.documents.notice?.message).toContain('сохранена'),
    )
    const mapId = result.current.editor.map!.id
    expect((await repo.getMap(mapId))?.bounds).toEqual({
      x: 0,
      y: 0,
      width: 120,
      height: 80,
    })
    expect(result.current.editor.dirty).toBe(false)
    expect(result.current.documents.hasUnsavedChanges).toBe(false)
    expect(result.current.documents.storedMaps.some((map) => map.id === mapId)).toBe(true)

    act(() => {
      result.current.editor.updateMapProperties({ name: 'Изменённая' })
    })
    expect(result.current.documents.hasUnsavedChanges).toBe(true)
    expect((await repo.getMap(mapId))?.name).toBe('Новая')
  }, 60000)

  it('защищает несохранённые правки при создании и открытии другой карты', async () => {
    const repo = createRepo()
    const saved = makeMap()
    await repo.saveMap(saved)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(result.current.documents.storedMaps.some((map) => map.id === saved.id)).toBe(
        true,
      ),
    )

    act(() => {
      result.current.documents.openStoredMap(saved)
    })
    await waitFor(() => expect(result.current.editor.map?.id).toBe(saved.id))
    expect(result.current.documents.hasUnsavedChanges).toBe(false)

    act(() => {
      result.current.editor.updateMapProperties({ name: 'Черновик' })
    })
    expect(result.current.documents.hasUnsavedChanges).toBe(true)

    act(() => {
      result.current.documents.createMap({ name: 'Другая', width: 50, height: 50 })
    })
    expect(result.current.documents.pendingReplacement?.kind).toBe('create')
    expect(result.current.editor.map?.name).toBe('Черновик')

    act(() => {
      result.current.documents.cancelPendingReplacement()
    })
    expect(result.current.documents.pendingReplacement).toBeNull()
    expect(result.current.editor.map?.name).toBe('Черновик')

    act(() => {
      result.current.documents.createMap({ name: 'Другая', width: 50, height: 50 })
    })
    act(() => {
      result.current.documents.confirmPendingReplacement()
    })
    await waitFor(() => expect(result.current.editor.map?.name).toBe('Другая'))
    expect(result.current.editor.canUndo).toBe(false)
  }, 60000)

  it('не теряет правки и новый контур, появившиеся во время асинхронного импорта', async () => {
    const repo = createRepo()
    const saved = makeMap()
    await repo.saveMap(saved)
    const incoming = makeMap({ id: 'async-import' })
    incoming.name = 'Импорт после записи'
    const formatted = formatMapDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const originalImport = repo.importDocument.bind(repo)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    vi.spyOn(repo, 'importDocument').mockImplementation(async (document, options) => {
      markStarted()
      await gate
      return originalImport(document, options)
    })

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.documents.loadingMaps).toBe(false))
    act(() => {
      result.current.documents.openStoredMap(saved)
    })
    await waitFor(() => expect(result.current.editor.map?.id).toBe(saved.id))
    expect(result.current.documents.hasUnsavedChanges).toBe(false)

    act(() => {
      result.current.documents.importMapJson(formatted.json, formatted.fileName)
    })
    await started
    expect(result.current.documents.busy).toBe(true)

    act(() => {
      result.current.editor.updateMapProperties({ name: 'Правка во время импорта' })
      result.current.editor.startObstacleTool(true)
      result.current.editor.addObstacleVertex({ x: 10, y: 10 })
      result.current.editor.addObstacleVertex({ x: 20, y: 10 })
    })
    expect(result.current.editor.obstacleDraft?.vertices).toHaveLength(2)
    release()

    await waitFor(() =>
      expect(result.current.documents.pendingReplacement).toMatchObject({
        kind: 'open',
        reason: 'imported',
      }),
    )
    expect(result.current.editor.map?.id).toBe(saved.id)
    expect(result.current.editor.map?.name).toBe('Правка во время импорта')
    expect(result.current.editor.obstacleDraft?.vertices).toHaveLength(2)
    expect(result.current.documents.notice?.tone).toBe('warning')
    expect(await repo.getMap('async-import')).toMatchObject({ name: 'Импорт после записи' })

    act(() => {
      result.current.documents.cancelPendingReplacement()
    })
    expect(result.current.editor.map?.name).toBe('Правка во время импорта')
    expect(result.current.editor.obstacleDraft?.vertices).toHaveLength(2)
  }, 60000)

  it('защищает правки, появившиеся во время подтверждения конфликта импорта', async () => {
    const repo = createRepo()
    const saved = makeMap()
    await repo.saveMap(saved)
    const incoming = makeMap()
    incoming.name = 'Импортированная'
    const formatted = formatMapDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.documents.loadingMaps).toBe(false))
    act(() => {
      result.current.documents.openStoredMap(saved)
    })
    await waitFor(() => expect(result.current.editor.map?.id).toBe(saved.id))
    act(() => {
      result.current.documents.importMapJson(formatted.json, formatted.fileName)
    })
    await waitFor(() =>
      expect(result.current.documents.pendingImport?.reason).toBe('exists'),
    )

    const originalImport = repo.importDocument.bind(repo)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    vi.spyOn(repo, 'importDocument').mockImplementation(async (document, options) => {
      markStarted()
      await gate
      return originalImport(document, options)
    })

    let pendingResolve!: Promise<void>
    act(() => {
      pendingResolve = result.current.documents.resolveImportConflict('replace')
    })
    await started
    act(() => {
      result.current.editor.updateMapProperties({ name: 'Правка при замене' })
      result.current.editor.startObstacleTool(true)
      result.current.editor.addObstacleVertex({ x: 15, y: 15 })
    })
    release()
    await act(async () => {
      await pendingResolve
    })

    await waitFor(() =>
      expect(result.current.documents.pendingReplacement).toMatchObject({
        kind: 'open',
        reason: 'imported',
      }),
    )
    expect(result.current.editor.map?.name).toBe('Правка при замене')
    expect(result.current.editor.obstacleDraft?.vertices).toHaveLength(1)
    expect((await repo.getMap(saved.id))?.name).toBe('Импортированная')
  }, 60000)

  it('считает незавершённый контур несохранённым и сохраняет его при записи', async () => {
    const repo = createRepo()
    const saved = makeMap()
    await repo.saveMap(saved)
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.documents.loadingMaps).toBe(false))
    act(() => {
      result.current.documents.openStoredMap(saved)
    })
    await waitFor(() => expect(result.current.editor.map?.id).toBe(saved.id))
    expect(result.current.documents.hasUnsavedChanges).toBe(false)

    act(() => {
      result.current.editor.startObstacleTool(false)
      result.current.editor.addObstacleVertex({ x: 10, y: 10 })
      result.current.editor.addObstacleVertex({ x: 30, y: 10 })
    })
    expect(result.current.documents.hasUnfinishedDraft).toBe(true)
    expect(result.current.documents.hasUnsavedChanges).toBe(true)

    act(() => {
      result.current.documents.createMap({ name: 'Другая', width: 50, height: 50 })
    })
    expect(result.current.documents.pendingReplacement?.kind).toBe('create')
    act(() => {
      result.current.documents.cancelPendingReplacement()
    })
    expect(result.current.editor.obstacleDraft?.vertices).toHaveLength(2)

    await act(async () => {
      await result.current.documents.saveCurrentMap()
    })
    await waitFor(() =>
      expect(result.current.documents.notice?.message).toContain('сохранена'),
    )
    expect(result.current.documents.notice?.tone).toBe('warning')
    expect(result.current.documents.notice?.message).toContain('контур')
    expect(result.current.editor.obstacleDraft?.vertices).toHaveLength(2)
    expect(result.current.documents.hasUnsavedChanges).toBe(true)

    act(() => {
      result.current.documents.openStoredMap(saved)
    })
    expect(result.current.documents.pendingReplacement?.kind).toBe('open')
    act(() => {
      result.current.documents.cancelPendingReplacement()
    })
    expect(result.current.editor.obstacleDraft?.vertices).toHaveLength(2)
  }, 60000)

  it('подтверждает конфликт импорта с актуальным expectedExisting', async () => {
    const repo = createRepo()
    const saved = makeMap()
    await repo.saveMap(saved)
    const incoming = makeMap()
    incoming.name = 'Импортированная'
    const formatted = formatMapDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.documents.loadingMaps).toBe(false))

    act(() => {
      result.current.documents.importMapJson(formatted.json, formatted.fileName)
    })
    await waitFor(() =>
      expect(result.current.documents.pendingImport?.reason).toBe('exists'),
    )
    expect(result.current.documents.pendingImport?.existing?.name).toBe('Этаж 1')
    expect((await repo.getMap(saved.id))?.name).toBe('Этаж 1')

    // Другой писатель изменил запись после показа конфликта.
    const newer = makeMap()
    newer.name = 'Актуальная версия'
    await repo.saveMap(newer)

    await act(async () => {
      await result.current.documents.resolveImportConflict('replace')
    })
    await waitFor(() =>
      expect(result.current.documents.pendingImport?.reason).toBe('changed'),
    )
    expect(result.current.documents.pendingImport?.existing?.name).toBe('Актуальная версия')
    expect((await repo.getMap(saved.id))?.name).toBe('Актуальная версия')

    await act(async () => {
      await result.current.documents.resolveImportConflict('replace')
    })
    await waitFor(() => expect(result.current.editor.map?.name).toBe('Импортированная'))
    expect(result.current.documents.pendingImport).toBeNull()
    expect((await repo.getMap(saved.id))?.name).toBe('Импортированная')
    expect(result.current.documents.hasUnsavedChanges).toBe(false)

    act(() => {
      result.current.editor.updateMapProperties({ name: 'Правка' })
    })
    expect(result.current.documents.hasUnsavedChanges).toBe(true)
  }, 60000)

  it('отклоняет чужой JSON и несохранённую невалидную геометрию', async () => {
    const repo = createRepo()
    const saved = makeMap()
    await repo.saveMap(saved)
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.documents.loadingMaps).toBe(false))

    act(() => {
      result.current.documents.importMapJson(
        JSON.stringify({ kind: 'group', version: 1, data: {} }),
        'group.json',
      )
    })
    expect(result.current.documents.notice?.tone).toBe('error')
    expect(result.current.documents.pendingImport).toBeNull()

    act(() => {
      result.current.documents.openStoredMap(saved)
    })
    await waitFor(() => expect(result.current.editor.map?.id).toBe(saved.id))
    act(() => {
      result.current.editor.moveObstacleBy('wall-1', { x: -25, y: -25 })
    })
    expect(result.current.editor.validation?.valid).toBe(false)
    await act(async () => {
      await result.current.documents.saveCurrentMap()
    })
    expect(result.current.documents.notice?.tone).toBe('error')
    expect((await repo.getMap(saved.id))?.obstacles[0]?.vertices[0]).toEqual({
      x: 30,
      y: 30,
    })

    act(() => {
      result.current.documents.downloadCurrentMap()
    })
    expect(result.current.documents.notice?.tone).toBe('error')
    expect(result.current.documents.notice?.message).toContain('невалидна')
    expect(result.current.documents.notice?.details?.join(' ')).toContain('POINT_ON_WALL')
    expect(result.current.documents.notice?.message).not.toContain('JSON карты скачан')
  }, 60000)
})
