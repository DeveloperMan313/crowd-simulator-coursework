import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormatIssue, ExchangeDocumentGroup } from '@/models/documents'
import type { Diagnostic } from '@/models/diagnostics'
import type { GroupEntity } from '@/models/group'
import type {
  ImportConflict,
  ImportConflictReason,
  ImportResult,
  LocalRepository,
  StorageDiagnostic,
} from '@/storage/repository'
import { useEditorStore } from '@/state/editorStore'
import {
  createDefaultGroupRepository,
  createNewGroupEntity,
  formatGroupDocument,
  loadStoredGroups,
  parseGroupImportJson,
  triggerJsonDownload,
  type NewGroupInput,
} from './group-document-adapter'
import { findAgentOwnershipConflicts } from './group-operations'

export interface GroupDocumentsNotice {
  tone: 'info' | 'success' | 'warning' | 'error'
  message: string
  issues?: FormatIssue[]
  diagnostics?: Diagnostic[]
}

export type PendingGroupReplacement =
  | { kind: 'create'; group: GroupEntity }
  | { kind: 'open'; group: GroupEntity }
  | { kind: 'import'; document: ExchangeDocumentGroup; fileName: string }

export interface PendingGroupDeletion {
  id: string
  name: string
  stored: boolean
  unsavedChanges: boolean
}

function conflictMessage(reason: ImportConflictReason): string {
  switch (reason) {
    case 'exists':
      return 'Группа с таким ID уже есть в локальном хранилище'
    case 'changed':
      return 'Сохранённая группа изменилась — требуется подтверждение актуального снимка'
    case 'deleted':
      return 'Сохранённая группа была удалена — требуется подтверждение импорта'
  }
}

export interface UseGroupDocumentsOptions {
  repository?: LocalRepository
}

export function useGroupDocuments(options: UseGroupDocumentsOptions = {}) {
  const [repository] = useState(() => options.repository ?? createDefaultGroupRepository())
  const groupSlot = useEditorStore((state) => state.groups)
  const [storedGroups, setStoredGroups] = useState<GroupEntity[]>([])
  const [storageDiagnostics, setStorageDiagnostics] = useState<StorageDiagnostic[]>([])
  const [storedIds, setStoredIds] = useState<Set<string>>(() => new Set())
  const storedIdsRef = useRef<Set<string>>(new Set())
  const [loadingGroups, setLoadingGroups] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<GroupDocumentsNotice | null>(null)
  const [pendingReplacement, setPendingReplacement] =
    useState<PendingGroupReplacement | null>(null)
  const [pendingDeletion, setPendingDeletion] = useState<PendingGroupDeletion | null>(null)
  const pendingImportRaw = useEditorStore((state) => state.pendingImport)
  const pendingImport =
    pendingImportRaw && pendingImportRaw.kind === 'group' ? pendingImportRaw : null

  const updateStoredIds = useCallback((ids: Set<string>) => {
    storedIdsRef.current = ids
    setStoredIds(ids)
  }, [])

  const refreshGroups = useCallback(async (): Promise<void> => {
    setLoadingGroups(true)
    try {
      const snapshot = await loadStoredGroups(repository)
      setStoredGroups(snapshot.groups)
      setStorageDiagnostics(snapshot.diagnostics)
      updateStoredIds(new Set(snapshot.groups.map((group) => group.id)))
    } catch (error) {
      setStorageDiagnostics([])
      setNotice({
        tone: 'error',
        message: `Не удалось прочитать локальное хранилище: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    } finally {
      setLoadingGroups(false)
    }
  }, [repository, updateStoredIds])

  useEffect(() => {
    void refreshGroups()
  }, [refreshGroups])

  const draft = groupSlot.draft
  const hasUnsavedChanges = (() => {
    if (!draft) return false
    return groupSlot.dirty || !storedIds.has(draft.id)
  })()

  useEffect(() => {
    if (!hasUnsavedChanges) return
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [hasUnsavedChanges])

  const openDraft = useCallback((group: GroupEntity): void => {
    useEditorStore.getState().openGroupDraft(group)
  }, [])

  const openImportedGroup = useCallback(
    (group: GroupEntity, message: string, diagnostics: Diagnostic[] = []): void => {
      openDraft(group)
      setNotice({
        tone: diagnostics.length > 0 ? 'warning' : 'success',
        message,
        ...(diagnostics.length > 0 ? { diagnostics } : {}),
      })
    },
    [openDraft],
  )

  const handleImportResult = useCallback(
    async (result: ImportResult): Promise<void> => {
      if (result.status === 'imported') {
        if (result.document.kind !== 'group') {
          setNotice({ tone: 'error', message: 'Ожидался документ группы' })
          return
        }
        await refreshGroups()
        openImportedGroup(
          result.entity as GroupEntity,
          `Группа «${result.entity.name}» импортирована из JSON`,
          result.diagnostics,
        )
        return
      }
      if (result.status === 'conflict') {
        useEditorStore.getState().holdImportConflict(result)
        setNotice({ tone: 'warning', message: conflictMessage(result.reason) })
        return
      }
      if (result.status === 'rejected') {
        setNotice({
          tone: 'error',
          message: result.error.message,
          ...(result.error.issues ? { issues: result.error.issues } : {}),
        })
        return
      }
      setNotice({ tone: 'info', message: 'Импорт отменён' })
    },
    [openImportedGroup, refreshGroups],
  )

  const executeAction = useCallback(
    async (action: PendingGroupReplacement): Promise<void> => {
      if (action.kind === 'create') {
        openDraft(action.group)
        setNotice({ tone: 'info', message: `Создана группа «${action.group.name}»` })
        return
      }
      if (action.kind === 'open') {
        openDraft(action.group)
        setNotice({ tone: 'success', message: `Открыта группа «${action.group.name}»` })
        return
      }
      setBusy(true)
      try {
        await handleImportResult(await repository.importDocument(action.document))
      } catch (error) {
        setNotice({
          tone: 'error',
          message: `Не удалось импортировать JSON: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      } finally {
        setBusy(false)
      }
    },
    [handleImportResult, openDraft, repository],
  )

  const requestReplacement = useCallback(
    (action: PendingGroupReplacement): void => {
      const current = useEditorStore.getState().groups.draft
      const dirtyNow =
        current !== null &&
        (useEditorStore.getState().groups.dirty || !storedIdsRef.current.has(current.id))
      if (dirtyNow) {
        setPendingReplacement(action)
        return
      }
      void executeAction(action)
    },
    [executeAction],
  )

  const confirmPendingReplacement = useCallback((): void => {
    const action = pendingReplacement
    setPendingReplacement(null)
    if (action) void executeAction(action)
  }, [executeAction, pendingReplacement])

  const cancelPendingReplacement = useCallback((): void => {
    setPendingReplacement(null)
  }, [])

  const createGroup = useCallback(
    (input: NewGroupInput): boolean => {
      const existing = new Set<string>(storedIdsRef.current)
      const currentId = useEditorStore.getState().groups.draft?.id
      if (currentId) existing.add(currentId)
      const created = createNewGroupEntity(input, existing)
      if (!created.ok) {
        setNotice({ tone: 'error', message: 'Не удалось создать группу', issues: created.issues })
        return false
      }
      requestReplacement({ kind: 'create', group: created.group })
      return true
    },
    [requestReplacement],
  )

  const openStoredGroup = useCallback(
    (group: GroupEntity): void => {
      requestReplacement({ kind: 'open', group: structuredClone(group) })
    },
    [requestReplacement],
  )

  const importGroupJson = useCallback(
    (json: string, fileName: string): boolean => {
      const parsed = parseGroupImportJson(json)
      if (!parsed.ok) {
        setNotice({
          tone: 'error',
          message: parsed.message,
          ...(parsed.issues ? { issues: parsed.issues } : {}),
        })
        return false
      }
      requestReplacement({
        kind: 'import',
        document: parsed.document,
        fileName,
      })
      return true
    },
    [requestReplacement],
  )

  const importGroupFile = useCallback(
    async (file: File): Promise<void> => {
      try {
        const text = await file.text()
        importGroupJson(text, file.name)
      } catch (error) {
        setNotice({
          tone: 'error',
          message: `Не удалось прочитать файл: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      }
    },
    [importGroupJson],
  )

  const resolveImportConflict = useCallback(
    async (decision: 'replace' | 'cancel'): Promise<void> => {
      if (decision === 'cancel') {
        await useEditorStore.getState().resolveImportConflict(repository, 'cancel')
        setNotice({ tone: 'info', message: 'Импорт отменён, сохранённая группа не изменена' })
        return
      }
      setBusy(true)
      try {
        const result = await useEditorStore
          .getState()
          .resolveImportConflict(repository, 'replace')
        if (!result) return
        if (result.status === 'conflict') {
          setNotice({ tone: 'warning', message: conflictMessage(result.reason) })
          return
        }
        await handleImportResult(result)
      } catch (error) {
        setNotice({
          tone: 'error',
          message: `Не удалось выполнить импорт: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      } finally {
        setBusy(false)
      }
    },
    [handleImportResult, repository],
  )

  const saveCurrentGroup = useCallback(async (): Promise<void> => {
    const current = useEditorStore.getState().groups.draft
    if (!current) {
      setNotice({ tone: 'warning', message: 'Группа не открыта' })
      return
    }
    setBusy(true)
    try {
      // Инвариант: агент принадлежит ровно одной группе. Проверяем актуальные
      // сохранённые записи, чтобы не пропустить конфликт из другого места.
      const storedRead = await repository.readGroups()
      const conflicts = findAgentOwnershipConflicts(current, storedRead.entities)
      if (conflicts.length > 0) {
        setNotice({
          tone: 'error',
          message: `Сохранение остановлено: агент ${conflicts[0]!.agentId} уже принадлежит группе «${conflicts[0]!.groupName}» (${conflicts[0]!.groupId})`,
          issues: conflicts.slice(0, 20).map((conflict) => ({
            path: `members.${conflict.agentId}`,
            message: `Агент ${conflict.agentId} уже принадлежит группе «${conflict.groupName}» (${conflict.groupId})`,
          })),
        })
        return
      }
      const result = await useEditorStore.getState().saveGroupDraft(repository)
      if (result.status === 'saved') {
        await refreshGroups()
        setNotice({
          tone: 'success',
          message: `Группа «${result.entity.name}» сохранена в IndexedDB`,
        })
      } else if (result.status === 'invalid') {
        setNotice({
          tone: 'error',
          message: 'Черновик группы не прошёл проверку схемы',
          issues: result.issues,
        })
      } else {
        setNotice({ tone: 'warning', message: 'Группа не открыта' })
      }
    } catch (error) {
      setNotice({
        tone: 'error',
        message: `Не удалось сохранить группу: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    } finally {
      setBusy(false)
    }
  }, [refreshGroups, repository])

  const downloadCurrentGroup = useCallback((): void => {
    const current = useEditorStore.getState().groups.draft
    if (!current) {
      setNotice({ tone: 'warning', message: 'Группа не открыта' })
      return
    }
    const formatted = formatGroupDocument(current)
    if (!formatted.ok) {
      setNotice({
        tone: 'error',
        message: 'Группа не прошла проверку формата для скачивания JSON',
        issues: formatted.issues,
      })
      return
    }
    try {
      triggerJsonDownload(formatted.fileName, formatted.json)
      setNotice({
        tone: 'success',
        message: `JSON группы скачан: ${formatted.fileName}`,
      })
    } catch (error) {
      setNotice({
        tone: 'error',
        message: `Не удалось скачать JSON: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    }
  }, [])

  const requestDeleteStoredGroup = useCallback((group: GroupEntity): void => {
    setPendingDeletion({
      id: group.id,
      name: group.name,
      stored: true,
      unsavedChanges: false,
    })
  }, [])

  const requestDeleteCurrentGroup = useCallback((): void => {
    const slot = useEditorStore.getState().groups
    const current = slot.draft
    if (!current) return
    const stored = storedIdsRef.current.has(current.id)
    setPendingDeletion({
      id: current.id,
      name: current.name,
      stored,
      unsavedChanges: slot.dirty || !stored,
    })
  }, [])

  const cancelPendingDeletion = useCallback((): void => {
    setPendingDeletion(null)
  }, [])

  const confirmPendingDeletion = useCallback(async (): Promise<void> => {
    const target = pendingDeletion
    setPendingDeletion(null)
    if (!target) return
    if (!target.stored) {
      useEditorStore.getState().clearGroupDraft()
      setNotice({ tone: 'info', message: `Несохранённая группа «${target.name}» удалена` })
      return
    }
    setBusy(true)
    try {
      await repository.deleteGroup(target.id)
      if (useEditorStore.getState().groups.draft?.id === target.id) {
        useEditorStore.getState().clearGroupDraft()
      }
      await refreshGroups()
      setNotice({
        tone: 'success',
        message: `Группа «${target.name}» удалена из IndexedDB. Расписания с её ссылками не удалялись.`,
      })
    } catch (error) {
      setNotice({
        tone: 'error',
        message: `Не удалось удалить группу: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    } finally {
      setBusy(false)
    }
  }, [pendingDeletion, refreshGroups, repository])

  const dismissNotice = useCallback((): void => {
    setNotice(null)
  }, [])

  const revertCurrentGroup = useCallback((): void => {
    useEditorStore.getState().revertGroupDraft()
  }, [])

  return {
    repository,
    draft,
    draftDirty: groupSlot.dirty,
    storedGroups,
    storageDiagnostics,
    loadingGroups,
    busy,
    notice,
    dismissNotice,
    pendingReplacement,
    pendingDeletion,
    pendingImport: pendingImport as ImportConflict | null,
    hasUnsavedChanges,
    refreshGroups,
    createGroup,
    openStoredGroup,
    importGroupJson,
    importGroupFile,
    saveCurrentGroup,
    downloadCurrentGroup,
    revertCurrentGroup,
    deleteCurrentGroup: requestDeleteCurrentGroup,
    requestDeleteStoredGroup,
    confirmPendingDeletion,
    cancelPendingDeletion,
    confirmPendingReplacement,
    cancelPendingReplacement,
    resolveImportConflict,
  }
}

export type GroupDocumentsController = ReturnType<typeof useGroupDocuments>
