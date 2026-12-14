import { useCallback, useEffect, useRef, useState } from 'react'
import type { Diagnostic } from '@/models/diagnostics'
import type {
  ExchangeDocumentSchedule,
  FormatIssue,
} from '@/models/documents'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'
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
  beginScheduleIntent,
  invalidateScheduleIntents,
  isCurrentScheduleIntent,
} from './schedule-intents'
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
  generation: number
  draft: ScheduleEntity | null
  original: ScheduleEntity | null
  dirty: boolean
}

function captureScheduleDraftSnapshot(): ScheduleDraftSnapshot {
  const state = useEditorStore.getState()
  const slot = state.schedules
  return {
    generation: state.schedulesGeneration,
    draft: slot.draft,
    original: slot.original,
    dirty: slot.dirty,
  }
}

function scheduleDraftMatchesSnapshot(snapshot: ScheduleDraftSnapshot): boolean {
  const state = useEditorStore.getState()
  const slot = state.schedules
  return (
    state.schedulesGeneration === snapshot.generation &&
    slot.draft === snapshot.draft &&
    slot.original === snapshot.original &&
    slot.dirty === snapshot.dirty
  )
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
  const listRequestSeqRef = useRef(0)
  const openRequestSeqRef = useRef(0)
  const scopeEpochRef = useRef(0)
  const scopeActiveRef = useRef(false)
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

  const captureScopeEpoch = useCallback((): number => scopeEpochRef.current, [])

  const isScopeActive = useCallback(
    (epoch: number): boolean =>
      scopeActiveRef.current && scopeEpochRef.current === epoch,
    [],
  )

  const invalidatePendingListRequests = useCallback((): void => {
    listRequestSeqRef.current += 1
    setLoading(false)
  }, [])

  const refreshData = useCallback(async (): Promise<void> => {
    if (!scopeActiveRef.current) return
    const scopeEpoch = scopeEpochRef.current
    const requestId = ++listRequestSeqRef.current
    setLoading(true)
    try {
      const snapshot = await loadStoredScheduleData(repository)
      if (
        !isScopeActive(scopeEpoch) ||
        listRequestSeqRef.current !== requestId
      ) {
        return
      }
      setStoredSchedules(snapshot.schedules)
      setStoredMaps(snapshot.maps)
      setStoredGroups(snapshot.groups)
      setStorageDiagnostics(snapshot.diagnostics)
      updateStoredIds(new Set(snapshot.schedules.map((schedule) => schedule.id)))
    } catch (error) {
      if (
        !isScopeActive(scopeEpoch) ||
        listRequestSeqRef.current !== requestId
      ) {
        return
      }
      setStorageDiagnostics([])
      setNotice({
        tone: 'error',
        message: `Не удалось прочитать локальное хранилище: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    } finally {
      if (
        isScopeActive(scopeEpoch) &&
        listRequestSeqRef.current === requestId
      ) {
        setLoading(false)
      }
    }
  }, [isScopeActive, repository, updateStoredIds])

  useEffect(() => {
    scopeActiveRef.current = true
    scopeEpochRef.current += 1
    void refreshData()
    return () => {
      scopeActiveRef.current = false
      scopeEpochRef.current += 1
      invalidateScheduleIntents()
    }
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

  const openStoredScheduleFromRepository = useCallback(
    async (scheduleId: string, cachedName: string): Promise<void> => {
      const requestId = ++openRequestSeqRef.current
      const scopeEpoch = captureScopeEpoch()
      const intentToken = beginScheduleIntent()
      const draftSnapshot = captureScheduleDraftSnapshot()
      const staleMessage = `Открытие расписания «${cachedName}» отменено: черновик или открытый слот изменился во время чтения`
      const isStillCurrent = (): boolean =>
        isScopeActive(scopeEpoch) &&
        isCurrentScheduleIntent(intentToken) &&
        openRequestSeqRef.current === requestId
      try {
        const read = await repository.readSchedule(scheduleId)
        if (!isStillCurrent()) return
        if (!scheduleDraftMatchesSnapshot(draftSnapshot)) {
          setNotice({ tone: 'warning', message: staleMessage })
          return
        }
        if (!read.ok) {
          setNotice({
            tone: 'error',
            message: `Не удалось открыть расписание «${cachedName}» (${scheduleId}): запись повреждена`,
            issues: read.diagnostics.flatMap((diagnostic) => diagnostic.issues),
          })
          return
        }
        if (!read.entity) {
          invalidatePendingListRequests()
          setStoredSchedules((previous) =>
            previous.filter((schedule) => schedule.id !== scheduleId),
          )
          const nextIds = new Set(storedIdsRef.current)
          nextIds.delete(scheduleId)
          updateStoredIds(nextIds)
          setNotice({
            tone: 'error',
            message: `Расписание «${cachedName}» (${scheduleId}) удалено или не найдено в локальном хранилище`,
          })
          return
        }
        const fresh = read.entity
        invalidatePendingListRequests()
        setStoredSchedules((previous) => {
          const exists = previous.some((schedule) => schedule.id === fresh.id)
          if (!exists) return [...previous, fresh]
          return previous.map((schedule) =>
            schedule.id === fresh.id ? fresh : schedule,
          )
        })
        if (!storedIdsRef.current.has(fresh.id)) {
          const nextIds = new Set(storedIdsRef.current)
          nextIds.add(fresh.id)
          updateStoredIds(nextIds)
        }
        setAutoPeriodSuggestion(false)
        openDraft(fresh)
        setNotice({
          tone: 'success',
          message: `Открыто расписание «${fresh.name}»`,
        })
      } catch (error) {
        if (!isStillCurrent()) return
        if (!scheduleDraftMatchesSnapshot(draftSnapshot)) {
          setNotice({ tone: 'warning', message: staleMessage })
          return
        }
        setNotice({
          tone: 'error',
          message: `Не удалось открыть расписание «${cachedName}»: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      }
    },
    [
      captureScopeEpoch,
      invalidatePendingListRequests,
      isScopeActive,
      openDraft,
      repository,
      updateStoredIds,
    ],
  )

  const handleImportResult = useCallback(
    async (
      result: ImportResult,
      options: {
        draftSnapshot: ScheduleDraftSnapshot
        scopeEpoch: number
        intentToken: number
      },
    ): Promise<void> => {
      if (
        !isScopeActive(options.scopeEpoch) ||
        !isCurrentScheduleIntent(options.intentToken)
      ) {
        return
      }
      if (result.status === 'imported') {
        if (result.document.kind !== 'schedule') {
          setNotice({ tone: 'error', message: 'Ожидался документ расписания' })
          return
        }
        await refreshData()
        if (
          !isScopeActive(options.scopeEpoch) ||
          !isCurrentScheduleIntent(options.intentToken)
        ) {
          return
        }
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
          if (
            useEditorStore
              .getState()
              .syncScheduleBaseFromImported(
                result.entity as ScheduleEntity,
                options.draftSnapshot.generation,
              )
          ) {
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
        if (!scheduleDraftMatchesSnapshot(options.draftSnapshot)) {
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
    [isScopeActive, openImportedSchedule, refreshData],
  )

  const executeAction = useCallback(
    async (action: PendingScheduleReplacement): Promise<void> => {
      if (action.kind === 'create') {
        if (!scopeActiveRef.current) return
        beginScheduleIntent()
        setAutoPeriodSuggestion(true)
        openDraft(action.schedule)
        setNotice({
          tone: 'info',
          message: `Создано расписание «${action.schedule.name}»`,
        })
        return
      }
      if (action.kind === 'open') {
        await openStoredScheduleFromRepository(
          action.schedule.id,
          action.schedule.name,
        )
        return
      }
      const scopeEpoch = captureScopeEpoch()
      const intentToken = beginScheduleIntent()
      if (!isScopeActive(scopeEpoch)) return
      const draftSnapshot = captureScheduleDraftSnapshot()
      setBusy(true)
      try {
        const result = await repository.importDocument(action.document)
        if (
          !isScopeActive(scopeEpoch) ||
          !isCurrentScheduleIntent(intentToken)
        ) {
          return
        }
        await handleImportResult(result, {
          draftSnapshot,
          scopeEpoch,
          intentToken,
        })
      } catch (error) {
        if (
          !isScopeActive(scopeEpoch) ||
          !isCurrentScheduleIntent(intentToken)
        ) {
          return
        }
        setNotice({
          tone: 'error',
          message: `Не удалось импортировать JSON: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      } finally {
        if (isScopeActive(scopeEpoch)) setBusy(false)
      }
    },
    [
      captureScopeEpoch,
      handleImportResult,
      isScopeActive,
      openDraft,
      openStoredScheduleFromRepository,
      repository,
    ],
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
      const scopeEpoch = captureScopeEpoch()
      try {
        const text = await file.text()
        if (!isScopeActive(scopeEpoch)) return
        importScheduleJson(text, file.name)
      } catch (error) {
        if (!isScopeActive(scopeEpoch)) return
        setNotice({
          tone: 'error',
          message: `Не удалось прочитать файл: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      }
    },
    [captureScopeEpoch, importScheduleJson, isScopeActive],
  )

  const resolveImportConflict = useCallback(
    async (decision: 'replace' | 'cancel'): Promise<void> => {
      const scopeEpoch = captureScopeEpoch()
      const intentToken = beginScheduleIntent()
      if (decision === 'cancel') {
        await useEditorStore.getState().resolveImportConflict(repository, 'cancel')
        if (
          !isScopeActive(scopeEpoch) ||
          !isCurrentScheduleIntent(intentToken)
        ) {
          return
        }
        setNotice({
          tone: 'info',
          message: 'Импорт отменён, сохранённое расписание не изменено',
        })
        return
      }
      if (!isScopeActive(scopeEpoch)) return
      setBusy(true)
      try {
        const draftSnapshot = captureScheduleDraftSnapshot()
        const result = await useEditorStore
          .getState()
          .resolveImportConflict(repository, 'replace')
        if (!result) return
        if (
          !isScopeActive(scopeEpoch) ||
          !isCurrentScheduleIntent(intentToken)
        ) {
          return
        }
        if (result.status === 'conflict') {
          setNotice({ tone: 'warning', message: conflictMessage(result.reason) })
          return
        }
        await handleImportResult(result, {
          draftSnapshot,
          scopeEpoch,
          intentToken,
        })
      } catch (error) {
        if (
          !isScopeActive(scopeEpoch) ||
          !isCurrentScheduleIntent(intentToken)
        ) {
          return
        }
        setNotice({
          tone: 'error',
          message: `Не удалось выполнить импорт: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      } finally {
        if (isScopeActive(scopeEpoch)) setBusy(false)
      }
    },
    [
      captureScopeEpoch,
      handleImportResult,
      isScopeActive,
      repository,
    ],
  )

  const saveCurrentSchedule = useCallback(async (): Promise<boolean> => {
    // Снимок фиксируется синхронно и ставится в общую очередь Zustand до
    // асинхронного чтения ссылок; проверка выполняется по этому же снимку.
    const currentDraft = useEditorStore.getState().schedules.draft
    if (!currentDraft) {
      if (scopeActiveRef.current) {
        setNotice({ tone: 'warning', message: 'Расписание не открыто' })
      }
      return false
    }
    const scopeEpoch = captureScopeEpoch()
    const intentToken = beginScheduleIntent()
    const submitted = structuredClone(currentDraft)
    const validation: {
      block: {
        message: string
        issues: FormatIssue[]
        diagnostics: Diagnostic[]
      } | null
    } = { block: null }
    if (isScopeActive(scopeEpoch)) setBusy(true)
    try {
      const result = await useEditorStore
        .getState()
        .saveScheduleDraftSnapshot(
          repository,
          submitted,
          async () => {
            // Чтение актуальных карт/групп и проверка ссылок идут внутри
            // очереди по типу и ID, но по снимку на момент клика.
            const snapshot = await loadStoredScheduleData(repository)
            if (isScopeActive(scopeEpoch)) {
              setStoredSchedules(snapshot.schedules)
              setStoredMaps(snapshot.maps)
              setStoredGroups(snapshot.groups)
              setStorageDiagnostics(snapshot.diagnostics)
              updateStoredIds(
                new Set(snapshot.schedules.map((schedule) => schedule.id)),
              )
            }
            const map = snapshot.maps.find((item) => item.id === submitted.mapId)
            const analysis = analyzeScheduleDraft(submitted, {
              map,
              groups: snapshot.groups,
            })
            if (!analysis.canSave) {
              validation.block = {
                message: getScheduleSaveBlockMessage(analysis),
                issues: analysis.issues,
                diagnostics: analysis.unresolvedLinks,
              }
              return {
                ok: false as const,
                result: {
                  status: 'invalid' as const,
                  issues:
                    analysis.issues.length > 0
                      ? analysis.issues
                      : analysis.unresolvedLinks.map((diagnostic) => ({
                          path: diagnostic.field ?? '',
                          message: diagnostic.message,
                        })),
                },
              }
            }
            return { ok: true as const }
          },
        )
      if (result.status === 'saved') {
        if (!isScopeActive(scopeEpoch)) return true
        await refreshData()
        if (!isScopeActive(scopeEpoch)) return true
        if (isCurrentScheduleIntent(intentToken)) {
          setAutoPeriodSuggestion(false)
          setNotice({
            tone: 'success',
            message: `Расписание «${result.entity.name}» сохранено в IndexedDB`,
          })
        }
        return true
      }
      if (!isScopeActive(scopeEpoch)) return false
      if (!isCurrentScheduleIntent(intentToken)) return false
      if (result.status === 'invalid') {
        if (validation.block) {
          setNotice({
            tone: 'error',
            message: validation.block.message,
            ...(validation.block.issues.length > 0
              ? { issues: validation.block.issues }
              : {}),
            ...(validation.block.diagnostics.length > 0
              ? { diagnostics: validation.block.diagnostics }
              : {}),
          })
        } else {
          setNotice({
            tone: 'error',
            message:
              'Сохранение расписания заблокировано: черновик не прошёл проверку схемы',
            issues: result.issues,
          })
        }
        return false
      }
      setNotice({ tone: 'warning', message: 'Расписание не открыто' })
      return false
    } catch (error) {
      if (
        isScopeActive(scopeEpoch) &&
        isCurrentScheduleIntent(intentToken)
      ) {
        setNotice({
          tone: 'error',
          message: `Не удалось сохранить расписание: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      }
      return false
    } finally {
      if (isScopeActive(scopeEpoch)) setBusy(false)
    }
  }, [
    captureScopeEpoch,
    isScopeActive,
    refreshData,
    repository,
    updateStoredIds,
  ])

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
      beginScheduleIntent()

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

  const hasUnsavedChangesNow = useCallback((): boolean => {
    const slot = useEditorStore.getState().schedules
    const current = slot.draft
    if (!current) return false
    return slot.dirty || !storedIdsRef.current.has(current.id)
  }, [])

  const notifyPendingChangesAfterSave = useCallback((): void => {
    setNotice({
      tone: 'warning',
      message:
        'Расписание сохранено, но в черновике есть более новые несохранённые правки — переход отменён',
    })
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
    hasUnsavedChangesNow,
    notifyPendingChangesAfterSave,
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
