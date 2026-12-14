import 'fake-indexeddb/auto'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeAgent, makeGroup } from '@/test/fixtures'
import { useEditorStore } from '@/state/editorStore'
import { createDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'
import {
  appendMembers,
  removeMember,
  setGroupName,
} from './group-operations'
import { formatGroupDocument } from './group-document-adapter'
import { useGroupDocuments } from './use-group-documents'

let counter = 0
const databases: ReturnType<typeof createDatabase>[] = []

function createRepo(): LocalRepository {
  counter += 1
  const db = createDatabase(
    `group-documents-test-${Date.now()}-${counter}-${Math.random().toString(36).slice(2)}`,
  )
  databases.push(db)
  return new LocalRepository(db)
}

function setup(repository: LocalRepository) {
  return renderHook(() => useGroupDocuments({ repository }))
}

beforeEach(() => {
  useEditorStore.getState().clearGroupDraft()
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

describe('документы группы поверх Zustand и IndexedDB', () => {
  it('создаёт, явно сохраняет и не подменяет сохранённую группу несохранённой правкой', async () => {
    const repo = createRepo()
    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loadingGroups).toBe(false))

    act(() => {
      result.current.createGroup({ name: 'Студенты' })
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Студенты'))
    expect(result.current.hasUnsavedChanges).toBe(true)
    expect(result.current.draftDirty).toBe(false)

    const groupId = result.current.draft!.id
    act(() => {
      useEditorStore.getState().updateGroupDraft((group) =>
        appendMembers(group, [makeAgent('agent-new', 'Новиков Пётр Ильич')]),
      )
    })
    expect(result.current.hasUnsavedChanges).toBe(true)
    expect(await repo.getGroup(groupId)).toBeUndefined()

    await act(async () => {
      await result.current.saveCurrentGroup()
    })
    await waitFor(() =>
      expect(result.current.notice?.message).toContain('сохранена'),
    )
    expect((await repo.getGroup(groupId))?.members.map((member) => member.id)).toEqual([
      'agent-new',
    ])
    expect(result.current.hasUnsavedChanges).toBe(false)
    expect(result.current.draftDirty).toBe(false)

    act(() => {
      useEditorStore.getState().updateGroupDraft((group) =>
        setGroupName(group, 'Изменённая'),
      )
    })
    expect(result.current.hasUnsavedChanges).toBe(true)
    expect((await repo.getGroup(groupId))?.name).toBe('Студенты')

    await act(async () => {
      await result.current.saveCurrentGroup()
    })
    await waitFor(() => expect(result.current.notice?.message).toContain('Изменённая'))
    expect((await repo.getGroup(groupId))?.name).toBe('Изменённая')
    expect(result.current.storedGroups.some((group) => group.id === groupId)).toBe(true)
  })

  it('защищает несохранённые правки при создании и открытии другой группы', async () => {
    const repo = createRepo()
    const saved = makeGroup({ id: 'group-saved', name: 'Сохранённая' })
    await repo.saveGroup(saved)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(result.current.storedGroups.some((group) => group.id === saved.id)).toBe(true),
    )

    act(() => {
      result.current.openStoredGroup(saved)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(saved.id))
    expect(result.current.hasUnsavedChanges).toBe(false)

    act(() => {
      useEditorStore.getState().updateGroupDraft((group) =>
        setGroupName(group, 'Черновик'),
      )
    })
    expect(result.current.hasUnsavedChanges).toBe(true)

    act(() => {
      result.current.createGroup({ name: 'Другая' })
    })
    expect(result.current.pendingReplacement?.kind).toBe('create')
    expect(result.current.draft?.name).toBe('Черновик')

    act(() => {
      result.current.cancelPendingReplacement()
    })
    expect(result.current.pendingReplacement).toBeNull()
    expect(result.current.draft?.name).toBe('Черновик')

    act(() => {
      result.current.openStoredGroup(saved)
    })
    expect(result.current.pendingReplacement?.kind).toBe('open')
    act(() => {
      result.current.confirmPendingReplacement()
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Сохранённая'))
    expect(result.current.hasUnsavedChanges).toBe(false)
  })

  it('импортирует JSON с сохранением ID и порядка и проходит конфликт снимка', async () => {
    const repo = createRepo()
    const saved = makeGroup({
      id: 'group-import',
      name: 'Исходная',
      memberIds: ['m-3', 'm-1', 'm-2'],
    })
    await repo.saveGroup(saved)
    const incoming = makeGroup({
      id: 'group-import',
      name: 'Импортированная',
      memberIds: ['m-2', 'm-3', 'm-1'],
    })
    const formatted = formatGroupDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loadingGroups).toBe(false))

    act(() => {
      result.current.importGroupJson(formatted.json, formatted.fileName)
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('exists'))
    expect(result.current.pendingImport?.existing?.name).toBe('Исходная')
    expect((await repo.getGroup(saved.id))?.name).toBe('Исходная')

    // Другой писатель изменил запись после показа конфликта.
    await repo.saveGroup({ ...saved, name: 'Актуальная версия' })

    await act(async () => {
      await result.current.resolveImportConflict('replace')
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('changed'))
    expect(result.current.pendingImport?.existing?.name).toBe('Актуальная версия')
    expect((await repo.getGroup(saved.id))?.name).toBe('Актуальная версия')

    await act(async () => {
      await result.current.resolveImportConflict('replace')
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Импортированная'))
    expect(result.current.pendingImport).toBeNull()
    const stored = await repo.getGroup(saved.id)
    expect(stored?.name).toBe('Импортированная')
    expect(stored?.members.map((member) => member.id)).toEqual(['m-2', 'm-3', 'm-1'])
    expect(result.current.draft?.members.map((member) => member.id)).toEqual([
      'm-2',
      'm-3',
      'm-1',
    ])
    expect(result.current.hasUnsavedChanges).toBe(false)
  })

  it('отменяет конфликт импорта без записи и отклоняет чужой JSON', async () => {
    const repo = createRepo()
    const saved = makeGroup({ id: 'group-cancel', name: 'Исходная' })
    await repo.saveGroup(saved)
    const incoming = formatGroupDocument({ ...saved, name: 'Новая' })
    expect(incoming.ok).toBe(true)
    if (!incoming.ok) return

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loadingGroups).toBe(false))

    act(() => {
      result.current.importGroupJson(incoming.json, incoming.fileName)
    })
    await waitFor(() => expect(result.current.pendingImport?.reason).toBe('exists'))
    await act(async () => {
      await result.current.resolveImportConflict('cancel')
    })
    expect(result.current.pendingImport).toBeNull()
    expect((await repo.getGroup(saved.id))?.name).toBe('Исходная')
    expect(result.current.notice?.tone).toBe('info')

    act(() => {
      result.current.importGroupJson(
        JSON.stringify({ kind: 'map', version: 1, data: {} }),
        'map.json',
      )
    })
    expect(result.current.notice?.tone).toBe('error')
    expect(result.current.pendingImport).toBeNull()
  })

  it('не сохраняет группу, если агент уже принадлежит другой группе', async () => {
    const repo = createRepo()
    const first = makeGroup({ id: 'group-first', name: 'Первая', memberIds: ['shared-agent'] })
    await repo.saveGroup(first)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(result.current.storedGroups.some((group) => group.id === first.id)).toBe(true),
    )

    act(() => {
      result.current.createGroup({ name: 'Вторая' })
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Вторая'))
    const secondId = result.current.draft!.id
    act(() => {
      useEditorStore.getState().updateGroupDraft((group) =>
        appendMembers(group, [makeAgent('shared-agent', 'Иванов Иван Иванович')]),
      )
    })
    await act(async () => {
      await result.current.saveCurrentGroup()
    })
    expect(result.current.notice?.tone).toBe('error')
    expect(result.current.notice?.message).toContain('уже принадлежит')
    expect(await repo.getGroup(secondId)).toBeUndefined()

    act(() => {
      useEditorStore.getState().updateGroupDraft((group) =>
        removeMember(group, 'shared-agent'),
      )
    })
    await act(async () => {
      await result.current.saveCurrentGroup()
    })
    expect((await repo.getGroup(secondId))?.members).toEqual([])
  })

  it('удаляет сохранённую и несохранённую группу через подтверждение', async () => {
    const repo = createRepo()
    const saved = makeGroup({ id: 'group-delete', name: 'Удаляемая' })
    await repo.saveGroup(saved)
    const { result } = setup(repo)
    await waitFor(() =>
      expect(result.current.storedGroups.some((group) => group.id === saved.id)).toBe(true),
    )

    act(() => {
      result.current.openStoredGroup(saved)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(saved.id))
    act(() => {
      result.current.deleteCurrentGroup()
    })
    expect(result.current.pendingDeletion?.stored).toBe(true)
    await act(async () => {
      await result.current.confirmPendingDeletion()
    })
    expect(result.current.draft).toBeNull()
    expect(await repo.getGroup(saved.id)).toBeUndefined()
    expect(result.current.storedGroups.some((group) => group.id === saved.id)).toBe(false)

    act(() => {
      result.current.createGroup({ name: 'Временная' })
    })
    await waitFor(() => expect(result.current.draft?.name).toBe('Временная'))
    act(() => {
      result.current.deleteCurrentGroup()
    })
    expect(result.current.pendingDeletion?.stored).toBe(false)
    await act(async () => {
      await result.current.confirmPendingDeletion()
    })
    expect(result.current.draft).toBeNull()
  })

  it('не теряет правки, сделанные во время ожидания импорта новой группы', async () => {
    const repo = createRepo()
    const current = makeGroup({ id: 'group-current', name: 'Текущая', memberIds: ['cur-1'] })
    await repo.saveGroup(current)
    const originalImport = repo.importDocument.bind(repo)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    repo.importDocument = async (document, options) => {
      await gate
      return originalImport(document, options)
    }

    const incoming = makeGroup({ id: 'group-incoming', name: 'Входящая', memberIds: ['in-1'] })
    const formatted = formatGroupDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loadingGroups).toBe(false))
    act(() => {
      result.current.openStoredGroup(current)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(current.id))

    act(() => {
      result.current.importGroupJson(formatted.json, formatted.fileName)
    })
    await waitFor(() => expect(result.current.busy).toBe(true))
    act(() => {
      useEditorStore.getState().updateGroupDraft((group) =>
        setGroupName(group, 'Правка во время импорта'),
      )
    })
    expect(result.current.hasUnsavedChanges).toBe(true)

    await act(async () => {
      release()
    })
    await waitFor(() =>
      expect(result.current.pendingReplacement).toMatchObject({
        kind: 'open',
        group: { id: 'group-incoming' },
      }),
    )
    expect(result.current.busy).toBe(false)
    expect(await repo.getGroup('group-incoming')).toBeDefined()
    expect(result.current.draft?.id).toBe('group-current')
    expect(result.current.draft?.name).toBe('Правка во время импорта')
    expect(result.current.pendingImport).toBeNull()

    act(() => {
      result.current.cancelPendingReplacement()
    })
    expect(result.current.draft?.name).toBe('Правка во время импорта')
    expect(result.current.hasUnsavedChanges).toBe(true)
  })

  it('не открывает диалог конфликта поверх правок, сделанных во время ожидания импорта', async () => {
    const repo = createRepo()
    const target = makeGroup({ id: 'group-target', name: 'Цель', memberIds: ['target-1'] })
    const current = makeGroup({ id: 'group-current', name: 'Текущая', memberIds: ['cur-1'] })
    await repo.saveGroup(target)
    await repo.saveGroup(current)
    const originalImport = repo.importDocument.bind(repo)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    repo.importDocument = async (document, options) => {
      await gate
      return originalImport(document, options)
    }

    const incoming = makeGroup({ id: 'group-target', name: 'Замена', memberIds: ['target-1'] })
    const formatted = formatGroupDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loadingGroups).toBe(false))
    act(() => {
      result.current.openStoredGroup(current)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(current.id))

    act(() => {
      result.current.importGroupJson(formatted.json, formatted.fileName)
    })
    await waitFor(() => expect(result.current.busy).toBe(true))
    act(() => {
      useEditorStore.getState().updateGroupDraft((group) =>
        setGroupName(group, 'Правка Б во время импорта'),
      )
    })

    await act(async () => {
      release()
    })
    await waitFor(() =>
      expect(result.current.pendingReplacement).toMatchObject({
        kind: 'import',
        fileName: formatted.fileName,
      }),
    )
    expect(result.current.busy).toBe(false)
    expect(result.current.pendingImport).toBeNull()
    expect(useEditorStore.getState().pendingImport).toBeNull()
    expect(result.current.draft?.name).toBe('Правка Б во время импорта')
    expect((await repo.getGroup('group-target'))?.name).toBe('Цель')

    act(() => {
      result.current.cancelPendingReplacement()
    })
    expect(result.current.draft?.name).toBe('Правка Б во время импорта')
    expect(result.current.hasUnsavedChanges).toBe(true)
  })

  it('учитывает неприменённый ввод, появившийся во время ожидания импорта', async () => {
    const repo = createRepo()
    const current = makeGroup({ id: 'group-current', name: 'Текущая', memberIds: ['cur-1'] })
    await repo.saveGroup(current)
    const originalImport = repo.importDocument.bind(repo)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    repo.importDocument = async (document, options) => {
      await gate
      return originalImport(document, options)
    }
    const incoming = makeGroup({ id: 'group-incoming', name: 'Входящая', memberIds: ['in-1'] })
    const formatted = formatGroupDocument(incoming)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return

    const { result } = setup(repo)
    await waitFor(() => expect(result.current.loadingGroups).toBe(false))
    act(() => {
      result.current.openStoredGroup(current)
    })
    await waitFor(() => expect(result.current.draft?.id).toBe(current.id))
    act(() => {
      result.current.registerInputBinding({
        hasUnappliedChanges: false,
        getSnapshot: () => 'before',
        commit: () => ({ ok: true }),
      })
    })
    act(() => {
      result.current.importGroupJson(formatted.json, formatted.fileName)
    })
    await waitFor(() => expect(result.current.busy).toBe(true))
    act(() => {
      result.current.registerInputBinding({
        hasUnappliedChanges: true,
        getSnapshot: () => 'after',
        commit: () => ({ ok: true }),
      })
    })
    expect(result.current.hasUnsavedChanges).toBe(true)

    await act(async () => {
      release()
    })
    await waitFor(() =>
      expect(result.current.pendingReplacement).toMatchObject({
        kind: 'open',
        group: { id: 'group-incoming' },
      }),
    )
    expect(result.current.draft?.id).toBe('group-current')
    expect(result.current.draft?.name).toBe('Текущая')
    expect(result.current.pendingImport).toBeNull()
  })
})
