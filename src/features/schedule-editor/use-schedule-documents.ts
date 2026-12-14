import { useCallback, useEffect, useRef, useState } from 'react'
import type { Diagnostic } from '@/models/diagnostics'
import {
  formatZodIssues,
  type ExchangeDocumentSchedule,
  type FormatIssue,
} from '@/models/documents'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import { ScheduleSchema, type ScheduleEntity } from '@/models/schedule'
import type {
  ImportConflict,
  ImportConflictReason,
  ImportResult,
  LocalRepository,
  StorageDiagnostic,
} from '@/storage/repository'
import { useEditorStore } from '@/state/editorStore'
import {
  createDefaultScheduleRepository,
  createNewScheduleEntity,
  formatScheduleDocument,
  generateScheduleId,
  loadStoredScheduleData,
  parseScheduleImportJson,
  triggerJsonDownload,
  type NewScheduleInput,
} from './schedule-document-adapter'
import {
  changeScheduleMap,
  createScheduleCopy,
} from './schedule-operations'
import {
  analyzeScheduleDraft,
  getScheduleSaveBlockMessage,
} from './schedule-validation'

export interface ScheduleDocumentsNotice {
  tone: 'info' | 'success' | 'warning' | 'error'
  message: string
  issues?: FormatIssue[]
  diagnostics?: Diagnostic[]
}

export type PendingScheduleReplacement =
  | { kind: 'create'; schedule: ScheduleEntity }
  | { kind: 'open'; schedule: ScheduleEntity }
  | { kind: 'import'; document: ExchangeDocumentSchedule; fileName: string }

export interface PendingMapChange {
  mapId: string
  mapName: string
}

function conflictMessage(reason: ImportConflictReason): string {
  switch (reason) {
    case 'exists':
      return 'Расписание с таким ID уже есть в локальном хранилище'
    case 'changed':
      return 'Сохранённое расписание изменилось — требуется подтверждение актуального снимка'
    case 'deleted':
      return 'Сохранённое расписание было удалено — требуется подтверждение импорта'
  }
}

export interface UseScheduleDocumentsOptions {
  repository?: LocalRepository
}

interface ScheduleDraftSnapshot {
  draft: ScheduleEntity | null
  original: ScheduleEntity | null
  dirty: boolean
}

function captureScheduleDraftSnapshot(): ScheduleDraftSnapshot {
  const slot = useEditorStore.getState().schedules
  return {
    draft: slot.draft,
    original: slot.original,
    dirty: slot.dirty,
  }
}

function scheduleDraftMatchesSnapshot(snapshot: ScheduleDraftSnapshot): boolean {
  const slot = useEditorStore.getState().schedules
  return (
    slot.draft === snapshot.draft &&
    slot.original === snapshot.original &&
    slot.dirty === snapshot.dirty
  )
}

const scheduleSaveQueues = new Map<string, Promise<void>>()

function enqueueScheduleSave<T>(
  scheduleId: string,
  task: () => Promise<T>,
): Promise<T> {
  const previous = scheduleSaveQueues.get(scheduleId)
  const result = previous === undefined ? task() : previous.then(task)
  let tail: Promise<void>
  tail = result.then(
    () => {
      if (scheduleSaveQueues.get(scheduleId) === tail) {
        scheduleSaveQueues.delete(scheduleId)
      }
    },
    () => {
      if (scheduleSaveQueues.get(scheduleId) === tail) {
        scheduleSaveQueues.delete(scheduleId)
      }
    },
  )
  scheduleSaveQueues.set(scheduleId, tail)
  return result
}

/**
 * Применяет результат явного сохранения к тому же открытому слоту.
 * Если пользователь успел изменить черновик, живая правка остаётся, а база
 * отката обновляется по фактически записанному документу. Другой слот не трогаем.
 */
function applySavedScheduleBase(
  scheduleId: string,
  saved: ScheduleEntity,
  submittedDraftJson: string,
): void {
  const slot = useEditorStore.getState().schedules
  if (!slot.draft || slot.draft.id !== scheduleId) return
  const savedCopy = structuredClone(saved)
  if (JSON.stringify(slot.draft) === submittedDraftJson) {
    useEditorStore.setState({
      schedules: {
        original: savedCopy,
        draft: structuredClone(savedCopy),
        dirty: false,
      },
    })
    return
  }
  useEditorStore.setState({
    schedules: {
      original: savedCopy,
      draft: slot.draft,
      dirty: JSON.stringify(slot.draft) !== JSON.stringify(savedCopy),
    },
  })
}

/**
 * Поздняя асинхронная замена того же ID: не затираем живую правку, но
 * актуализируем базу отката по фактически записанному документу.
 */
function applyImportedScheduleBase(imported: ScheduleEntity): boolean {
  const slot = useEditorStore.getState().schedules
  if (!slot.draft || slot.draft.id !== imported.id) return false
  const savedCopy = structuredClone(imported)
  const same = JSON.stringify(slot.draft) === JSON.stringify(savedCopy)
  useEditorStore.setState({
    schedules: {
      original: savedCopy,
      draft: same ? structuredClone(savedCopy) : slot.draft,
      dirty: !same,
    },
  })
  return true
}

export function useScheduleDocuments(options: UseScheduleDocumentsOptions = {}) {
  const [repository] = useState(
    () => options.repository ?? createDefaultScheduleRepository(),
  )
  const scheduleSlot = useEditorStore((state) => state.schedules)
  const [storedSchedules, setStoredSchedules] = useState<ScheduleEntity[]>([])
  const [storedMaps, setStoredMaps] = useState<MapEntity[]>([])
  const [storedGroups, setStoredGroups] = useState<GroupEntity[]>([])
  const [storageDiagnostics, setStorageDiagnostics] = useState<StorageDiagnostic[]>([])
  const [storedIds, setStoredIds] = useState<Set<string>>(() => new Set())
  const storedIdsRef = useRef<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [autoPeriodSuggestion, setAutoPeriodSuggestion] = useState(false)
  const [notice, setNotice] = useState<ScheduleDocumentsNotice | null>(null)
  const [pendingReplacement, setPendingReplacement] =
    useState<PendingScheduleReplacement | null>(null)
  const [pendingMapChange, setPendingMapChange] =
    useState<PendingMapChange | null>(null)
  const pendingImportRaw = useEditorStore((state) => state.pendingImport)
  const pendingImport =
    pendingImportRaw && pendingImportRaw.kind === 'schedule'
      ? pendingImportRaw
      : null

  const updateStoredIds = useCallback((ids: Set<string>) => {
    storedIdsRef.current = ids
    setStoredIds(ids)
  }, [])

  const refreshData = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const snapshot = await loadStoredScheduleData(repository)
      setStoredSchedules(snapshot.schedules)
      setStoredMaps(snapshot.maps)
      setStoredGroups(snapshot.groups)
      setStorageDiagnostics(snapshot.diagnostics)
      updateStoredIds(new Set(snapshot.schedules.map((schedule) => schedule.id)))
    } catch (error) {
      setStorageDiagnostics([])
      setNotice({
        tone: 'error',
        message: `Не удалось прочитать локальное хранилище: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    } finally {
      setLoading(false)
    }
  }, [repository, updateStoredIds])

  useEffect(() => {
    void refreshData()
  }, [refreshData])

  const draft = scheduleSlot.draft
  const hasUnsavedChanges = (() => {
    if (!draft) return false
    return scheduleSlot.dirty || !storedIds.has(draft.id)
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

  const openDraft = useCallback((schedule: ScheduleEntity): void => {
    useEditorStore.getState().openScheduleDraft(schedule)
  }, [])

  const openImportedSchedule = useCallback(
    (
      schedule: ScheduleEntity,
      message: string,
      diagnostics: Diagnostic[] = [],
    ): void => {
      setAutoPeriodSuggestion(false)
      openDraft(schedule)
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
      options: { draftSnapshot?: ScheduleDraftSnapshot } = {},
    ): Promise<void> => {
      if (result.status === 'imported') {
        if (result.document.kind !== 'schedule') {
          setNotice({ tone: 'error', message: 'Ожидался документ расписания' })
          return
        }
        await refreshData()
        const shouldOpen =
          options.draftSnapshot === undefined ||
          scheduleDraftMatchesSnapshot(options.draftSnapshot)
        if (shouldOpen) {
          openImportedSchedule(
            result.entity as ScheduleEntity,
            `Расписание «${result.entity.name}» импортировано из JSON`,
            result.diagnostics,
          )
        } else {
          if (applyImportedScheduleBase(result.entity as ScheduleEntity)) {
            setAutoPeriodSuggestion(false)
          }
          setNotice({
            tone: result.diagnostics.length > 0 ? 'warning' : 'info',
            message: `Расписание «${result.entity.name}» импортировано в IndexedDB, но более новый черновик не заменён`,
            ...(result.diagnostics.length > 0
              ? { diagnostics: result.diagnostics }
              : {}),
          })
        }
        return
      }
      if (result.status === 'conflict') {
        if (
          options.draftSnapshot !== undefined &&
          !scheduleDraftMatchesSnapshot(options.draftSnapshot)
        ) {
          setNotice({
            tone: 'warning',
            message:
              'Импорт не применён: черновик расписания был изменён позже. Повторите импорт.',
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
    [openImportedSchedule, refreshData],
  )

  const executeAction = useCallback(
    async (action: PendingScheduleReplacement): Promise<void> => {
      if (action.kind === 'create') {
        setAutoPeriodSuggestion(true)
        openDraft(action.schedule)
        setNotice({
          tone: 'info',
          message: `Создано расписание «${action.schedule.name}»`,
        })
        return
      }
      if (action.kind === 'open') {
        setAutoPeriodSuggestion(false)
        openDraft(action.schedule)
        setNotice({
          tone: 'success',
          message: `Открыто расписание «${action.schedule.name}»`,
        })
        return
      }
      setBusy(true)
      try {
        const draftSnapshot = captureScheduleDraftSnapshot()
        const result = await repository.importDocument(action.document)
        await handleImportResult(result, { draftSnapshot })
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
    (action: PendingScheduleReplacement): void => {
      const current = useEditorStore.getState().schedules.draft
      const dirtyNow =
        current !== null &&
        (useEditorStore.getState().schedules.dirty ||
          !storedIdsRef.current.has(current.id))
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

  const createSchedule = useCallback(
    (input: NewScheduleInput): boolean => {
      const existing = new Set<string>(storedIdsRef.current)
      const currentId = useEditorStore.getState().schedules.draft?.id
      if (currentId) existing.add(currentId)
      const created = createNewScheduleEntity(input, existing)
      if (!created.ok) {
        setNotice({
          tone: 'error',
          message: 'Не удалось создать расписание',
          issues: created.issues,
        })
        return false
      }
      requestReplacement({ kind: 'create', schedule: created.schedule })
      return true
    },
    [requestReplacement],
  )

  const openStoredSchedule = useCallback(
    (schedule: ScheduleEntity): void => {
      requestReplacement({ kind: 'open', schedule: structuredClone(schedule) })
    },
    [requestReplacement],
  )

  const importScheduleJson = useCallback(
    (json: string, fileName: string): boolean => {
      const parsed = parseScheduleImportJson(json)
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

  const importScheduleFile = useCallback(
    async (file: File): Promise<void> => {
      try {
        const text = await file.text()
        importScheduleJson(text, file.name)
      } catch (error) {
        setNotice({
          tone: 'error',
          message: `Не удалось прочитать файл: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      }
    },
    [importScheduleJson],
  )

  const resolveImportConflict = useCallback(
    async (decision: 'replace' | 'cancel'): Promise<void> => {
      if (decision === 'cancel') {
        await useEditorStore.getState().resolveImportConflict(repository, 'cancel')
        setNotice({
          tone: 'info',
          message: 'Импорт отменён, сохранённое расписание не изменено',
        })
        return
      }
      setBusy(true)
      try {
        const draftSnapshot = captureScheduleDraftSnapshot()
        const result = await useEditorStore
          .getState()
          .resolveImportConflict(repository, 'replace')
        if (!result) return
        if (result.status === 'conflict') {
          setNotice({ tone: 'warning', message: conflictMessage(result.reason) })
          return
        }
        await handleImportResult(result, { draftSnapshot })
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

  const saveCurrentSchedule = useCallback(async (): Promise<boolean> => {
    // Снимок и структурная проверка фиксируются синхронно, до первого await.
    const slot = useEditorStore.getState().schedules
    const currentDraft = slot.draft
    if (!currentDraft) {
      setNotice({ tone: 'warning', message: 'Расписание не открыто' })
      return false
    }
    const submitted = structuredClone(currentDraft)
    const submittedJson = JSON.stringify(submitted)
    const submittedId = submitted.id
    const parsed = ScheduleSchema.safeParse(submitted)
    if (!parsed.success) {
      setNotice({
        tone: 'error',
        message:
          'Сохранение расписания заблокировано: черновик не прошёл проверку схемы',
        issues: formatZodIssues(parsed.error),
      })
      return false
    }
    const prepared = parsed.data
    setBusy(true)
    try {
      // Ссылки проверяем по актуальным картам и группам, но по снимку на момент клика.
      const snapshot = await loadStoredScheduleData(repository)
      setStoredSchedules(snapshot.schedules)
      setStoredMaps(snapshot.maps)
      setStoredGroups(snapshot.groups)
      setStorageDiagnostics(snapshot.diagnostics)
      updateStoredIds(new Set(snapshot.schedules.map((schedule) => schedule.id)))

      const map = snapshot.maps.find((item) => item.id === submitted.mapId)
      const analysis = analyzeScheduleDraft(submitted, {
        map,
        groups: snapshot.groups,
      })
      if (!analysis.canSave) {
        setNotice({
          tone: 'error',
          message: getScheduleSaveBlockMessage(analysis),
          ...(analysis.issues.length > 0 ? { issues: analysis.issues } : {}),
          ...(analysis.unresolvedLinks.length > 0
            ? { diagnostics: analysis.unresolvedLinks }
            : {}),
        })
        return false
      }

      const saved = await enqueueScheduleSave(submittedId, () =>
        repository.saveSchedule(structuredClone(prepared)),
      )
      applySavedScheduleBase(submittedId, saved, submittedJson)
      await refreshData()
      setAutoPeriodSuggestion(false)
      setNotice({
        tone: 'success',
        message: `Расписание «${saved.name}» сохранено в IndexedDB`,
      })
      return true
    } catch (error) {
      setNotice({
        tone: 'error',
        message: `Не удалось сохранить расписание: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
      return false
    } finally {
      setBusy(false)
    }
  }, [refreshData, repository, updateStoredIds])

  const downloadCurrentSchedule = useCallback((): void => {
    const current = useEditorStore.getState().schedules.draft
    if (!current) {
      setNotice({ tone: 'warning', message: 'Расписание не открыто' })
      return
    }
    const formatted = formatScheduleDocument(current)
    if (!formatted.ok) {
      setNotice({
        tone: 'error',
        message: 'Расписание не прошло проверку формата для скачивания JSON',
        issues: formatted.issues,
      })
      return
    }
    try {
      triggerJsonDownload(formatted.fileName, formatted.json)
      setNotice({
        tone: 'success',
        message: `JSON расписания скачан: ${formatted.fileName}`,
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

  const revertCurrentSchedule = useCallback((): void => {
    setAutoPeriodSuggestion(false)
    useEditorStore.getState().revertScheduleDraft()
  }, [])

  const requestMapChange = useCallback(
    (mapId: string): void => {
      const current = useEditorStore.getState().schedules.draft
      if (!current) return
      if (current.mapId === mapId) return
      const map = storedMaps.find((item) => item.id === mapId)
      setPendingMapChange({ mapId, mapName: map?.name ?? mapId })
    },
    [storedMaps],
  )

  const cancelMapChange = useCallback((): void => {
    setPendingMapChange(null)
  }, [])

  const resolveMapChange = useCallback(
    (mode: 'overwrite' | 'copy'): void => {
      const pending = pendingMapChange
      setPendingMapChange(null)
      if (!pending) return
      const current = useEditorStore.getState().schedules.draft
      if (!current) return

      if (mode === 'overwrite') {
        useEditorStore
          .getState()
          .updateScheduleDraft((schedule) =>
            changeScheduleMap(schedule, pending.mapId),
          )
        setNotice({
          tone: 'info',
          message: `Карта расписания изменена на «${pending.mapName}». Ссылки на точки очищены; сохраните привязки и выполните явное сохранение.`,
        })
        return
      }

      const existing = new Set(storedIdsRef.current)
      existing.add(current.id)
      const copy = createScheduleCopy(
        current,
        generateScheduleId(existing),
        pending.mapId,
      )
      setAutoPeriodSuggestion(false)
      openDraft(copy)
      setNotice({
        tone: 'info',
        message: `Создана копия расписания «${copy.name}» (ID: ${copy.id}) на карте «${pending.mapName}». Исходное расписание не изменено; ссылки на точки очищены.`,
      })
    },
    [openDraft, pendingMapChange],
  )

  const discardPendingChanges = useCallback((): void => {
    const slot = useEditorStore.getState().schedules
    const current = slot.draft
    if (!current) return
    setAutoPeriodSuggestion(false)
    if (storedIdsRef.current.has(current.id)) {
      useEditorStore.getState().revertScheduleDraft()
    } else {
      useEditorStore.getState().clearScheduleDraft()
    }
  }, [])

  const dismissNotice = useCallback((): void => {
    setNotice(null)
  }, [])

  return {
    repository,
    draft,
    draftDirty: scheduleSlot.dirty,
    storedSchedules,
    storedMaps,
    storedGroups,
    storageDiagnostics,
    loading,
    busy,
    autoPeriodSuggestion,
    notice,
    dismissNotice,
    pendingReplacement,
    pendingMapChange,
    pendingImport: pendingImport as ImportConflict | null,
    hasUnsavedChanges,
    refreshData,
    createSchedule,
    openStoredSchedule,
    importScheduleJson,
    importScheduleFile,
    saveCurrentSchedule,
    downloadCurrentSchedule,
    revertCurrentSchedule,
    discardPendingChanges,
    confirmPendingReplacement,
    cancelPendingReplacement,
    resolveImportConflict,
    requestMapChange,
    cancelMapChange,
    resolveMapChange,
  }
}

export type ScheduleDocumentsController = ReturnType<
  typeof useScheduleDocuments
>
