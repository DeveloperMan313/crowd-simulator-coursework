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

export type GroupInputCommitResult =
  | { ok: true }
  | { ok: false; message: string; issues?: FormatIssue[] }

/**
 * Связь между локальными формами группы (имя, форма участника, добавление)
 * и документом: позволяет учитывать неприменённый ввод как несохранённый,
 * коммитить его при сохранении и проверять изменения во время импорта.
 */
export interface GroupInputBinding {
  hasUnappliedChanges: boolean
  getSnapshot: () => string
  commit: () => GroupInputCommitResult
}

interface EditBaseline {
  draftJson: string | null
  inputSnapshot: string
}

interface ActiveGroupEditorSession {
  id: number
  notify: (notice: GroupDocumentsNotice) => void
  refresh: () => void
}

let nextGroupEditorSessionId = 0
let activeGroupEditorSession: ActiveGroupEditorSession | null = null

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
  const sessionIdRef = useRef<number | null>(null)
  if (sessionIdRef.current === null) {
    sessionIdRef.current = ++nextGroupEditorSessionId
  }
  const sessionId = sessionIdRef.current
  const isActiveSession = useCallback(
    () => activeGroupEditorSession?.id === sessionId,
    [sessionId],
  )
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
  const [hasUnappliedChanges, setHasUnappliedChanges] = useState(false)
  const [inputResetToken, setInputResetToken] = useState(0)
  const inputBindingRef = useRef<GroupInputBinding | null>(null)
  const unappliedRef = useRef(false)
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

  useEffect(() => {
    const session: ActiveGroupEditorSession = {
      id: sessionId,
      notify: (nextNotice) => setNotice(nextNotice),
      refresh: () => {
        void refreshGroups()
      },
    }
    activeGroupEditorSession = session
    return () => {
      if (activeGroupEditorSession?.id === sessionId) {
        activeGroupEditorSession = null
      }
    }
  }, [refreshGroups, sessionId])

  const draft = groupSlot.draft
  const baseUnsaved =
    draft !== null && (groupSlot.dirty || !storedIds.has(draft.id))
  const hasUnsavedChanges =
    baseUnsaved || (draft !== null && hasUnappliedChanges)

  useEffect(() => {
    if (!hasUnsavedChanges) return
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [hasUnsavedChanges])

  const registerInputBinding = useCallback((binding: GroupInputBinding): void => {
    inputBindingRef.current = binding
    unappliedRef.current = binding.hasUnappliedChanges
    setHasUnappliedChanges(binding.hasUnappliedChanges)
  }, [])

  const currentHasUnsavedChanges = useCallback((): boolean => {
    const slot = useEditorStore.getState().groups
    const current = slot.draft
    return (
      current !== null &&
      (slot.dirty ||
        !storedIdsRef.current.has(current.id) ||
        unappliedRef.current)
    )
  }, [])

  const currentDraftJson = (): string | null => {
    const current = useEditorStore.getState().groups.draft
    return current ? JSON.stringify(current) : null
  }

  const currentInputSnapshot = (): string =>
    inputBindingRef.current?.getSnapshot() ?? ''

  const captureBaseline = useCallback(
    (): EditBaseline => ({
      draftJson: currentDraftJson(),
      inputSnapshot: currentInputSnapshot(),
    }),
    [],
  )

  const hasEditsChangedSince = useCallback((baseline: EditBaseline): boolean => {
    return (
      currentDraftJson() !== baseline.draftJson ||
      currentInputSnapshot() !== baseline.inputSnapshot
    )
  }, [])

  const openDraft = useCallback((group: GroupEntity): void => {
    if (!isActiveSession()) return
    useEditorStore.getState().openGroupDraft(group)
    setInputResetToken((token) => token + 1)
  }, [isActiveSession])

  const notifyStaleImportResult = useCallback((result: ImportResult): void => {
    const active = activeGroupEditorSession
    if (!active || active.id === sessionId) return
    if (result.status === 'imported') {
      if (result.document.kind !== 'group') return
      const group = result.entity as GroupEntity
      active.refresh()
      active.notify({
        tone: 'info',
        message: `Группа «${group.name}» импортирована в фоне; текущий редактор не изменён`,
      })
      return
    }
    if (result.status === 'conflict') {
      active.notify({
        tone: 'warning',
        message: 'Импорт из прежнего сеанса получил конфликт ID; текущий редактор не изменён',
      })
      return
    }
    if (result.status === 'rejected') {
      active.notify({
        tone: 'error',
        message: result.error.message,
        ...(result.error.issues ? { issues: result.error.issues } : {}),
      })
    }
  }, [sessionId])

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
    async (
      result: ImportResult,
      baseline?: EditBaseline,
      fileName?: string,
    ): Promise<void> => {
      if (!isActiveSession()) {
        notifyStaleImportResult(result)
        return
      }
      if (result.status === 'imported') {
        if (result.document.kind !== 'group') {
          setNotice({ tone: 'error', message: 'Ожидался документ группы' })
          return
        }
        await refreshGroups()
        if (!isActiveSession()) {
          notifyStaleImportResult(result)
          return
        }
        const group = result.entity as GroupEntity
        // Запись в IndexedDB уже выполнена. Открытие импортированной группы
        // заменяет текущий черновик, поэтому при любых несохранённых правках
        // (включая неприменённый ввод) требуется отдельное подтверждение.
        if (currentHasUnsavedChanges()) {
          setNotice({
            tone: 'warning',
            message: `Группа «${group.name}» импортирована, но открытие заменит несохранённые правки — подтвердите открытие`,
          })
          setPendingReplacement({ kind: 'open', group: structuredClone(group) })
          return
        }
        openImportedGroup(
          group,
          `Группа «${group.name}» импортирована из JSON`,
          result.diagnostics,
        )
        return
      }
      if (result.status === 'conflict') {
        if (
          baseline &&
          hasEditsChangedSince(baseline) &&
          currentHasUnsavedChanges()
        ) {
          if (result.document.kind !== 'group') {
            setNotice({ tone: 'error', message: 'Ожидался документ группы' })
            return
          }
          setNotice({
            tone: 'warning',
            message:
              'Во время импорта появились несохранённые правки — подтвердите импорт ещё раз',
          })
          setPendingReplacement({
            kind: 'import',
            document: result.document,
            fileName: fileName ?? `${result.id}.json`,
          })
          return
        }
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
    [
      currentHasUnsavedChanges,
      hasEditsChangedSince,
      isActiveSession,
      notifyStaleImportResult,
      openImportedGroup,
      refreshGroups,
    ],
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
      const baseline = captureBaseline()
      setBusy(true)
      try {
        const result = await repository.importDocument(action.document)
        await handleImportResult(result, baseline, action.fileName)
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
    [captureBaseline, handleImportResult, openDraft, repository],
  )

  const requestReplacement = useCallback(
    (action: PendingGroupReplacement): void => {
      const slot = useEditorStore.getState().groups
      const current = slot.draft
      const dirtyNow =
        current !== null &&
        (slot.dirty ||
          !storedIdsRef.current.has(current.id) ||
          unappliedRef.current)
      if (dirtyNow) {
        setPendingReplacement(action)
        return
      }
      void executeAction(action)
    },
    [executeAction],
  )

  const discardPendingChanges = useCallback((): void => {
    const slot = useEditorStore.getState().groups
    const current = slot.draft
    if (!current) {
      setInputResetToken((token) => token + 1)
      return
    }
    if (storedIdsRef.current.has(current.id)) {
      useEditorStore.getState().revertGroupDraft()
    } else {
      useEditorStore.getState().clearGroupDraft()
    }
    setInputResetToken((token) => token + 1)
  }, [])

  const confirmPendingReplacement = useCallback((): void => {
    const action = pendingReplacement
    setPendingReplacement(null)
    if (!action) return
    // «Продолжить без сохранения» — явное решение отбросить и применённые,
    // и неприменённые правки текущего редактора до выполнения действия.
    discardPendingChanges()
    void executeAction(action)
  }, [discardPendingChanges, executeAction, pendingReplacement])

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
        const baseline = captureBaseline()
        const result = await useEditorStore
          .getState()
          .resolveImportConflict(repository, 'replace')
        if (!result) return
        if (!isActiveSession()) {
          if (
            result.status === 'conflict' &&
            useEditorStore.getState().pendingImport === result
          ) {
            useEditorStore.getState().clearImportConflict()
          }
          notifyStaleImportResult(result)
          return
        }
        if (result.status === 'conflict') {
          setNotice({ tone: 'warning', message: conflictMessage(result.reason) })
          return
        }
        await handleImportResult(result, baseline)
      } catch (error) {
        if (isActiveSession()) {
          setNotice({
            tone: 'error',
            message: `Не удалось выполнить импорт: ${
              error instanceof Error ? error.message : 'неизвестная ошибка'
            }`,
          })
        }
      } finally {
        setBusy(false)
      }
    },
    [
      captureBaseline,
      handleImportResult,
      isActiveSession,
      notifyStaleImportResult,
      repository,
    ],
  )

  const commitPendingInputs = useCallback((): GroupInputCommitResult => {
    const binding = inputBindingRef.current
    if (!binding) return { ok: true }
    return binding.commit()
  }, [])

  const saveCurrentGroup = useCallback(async (): Promise<boolean> => {
    let current = useEditorStore.getState().groups.draft
    if (!current) {
      setNotice({ tone: 'warning', message: 'Группа не открыта' })
      return false
    }
    setBusy(true)
    try {
      const committed = commitPendingInputs()
      if (!committed.ok) {
        setNotice({
          tone: 'error',
          message: committed.message,
          ...(committed.issues ? { issues: committed.issues } : {}),
        })
        return false
      }
      current = useEditorStore.getState().groups.draft
      if (!current) {
        setNotice({ tone: 'warning', message: 'Группа не открыта' })
        return false
      }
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
        return false
      }
      const result = await useEditorStore.getState().saveGroupDraft(repository)
      if (result.status === 'saved') {
        await refreshGroups()
        setNotice({
          tone: 'success',
          message: `Группа «${result.entity.name}» сохранена в IndexedDB`,
        })
        return true
      }
      if (result.status === 'invalid') {
        setNotice({
          tone: 'error',
          message: 'Черновик группы не прошёл проверку схемы',
          issues: result.issues,
        })
        return false
      }
      setNotice({ tone: 'warning', message: 'Группа не открыта' })
      return false
    } catch (error) {
      setNotice({
        tone: 'error',
        message: `Не удалось сохранить группу: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
      return false
    } finally {
      setBusy(false)
    }
  }, [commitPendingInputs, refreshGroups, repository])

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
    const slot = useEditorStore.getState().groups
    const current = slot.draft
    const deletingCurrent = current?.id === group.id
    setPendingDeletion({
      id: group.id,
      name: group.name,
      stored: true,
      unsavedChanges:
        deletingCurrent &&
        (slot.dirty || unappliedRef.current || !storedIdsRef.current.has(group.id)),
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
      unsavedChanges: slot.dirty || !stored || unappliedRef.current,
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
    setInputResetToken((token) => token + 1)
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
    hasUnappliedChanges,
    inputResetToken,
    registerInputBinding,
    refreshGroups,
    createGroup,
    openStoredGroup,
    importGroupJson,
    importGroupFile,
    saveCurrentGroup,
    downloadCurrentGroup,
    revertCurrentGroup,
    discardPendingChanges,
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
