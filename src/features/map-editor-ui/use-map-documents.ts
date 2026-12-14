import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormatIssue, ExchangeDocumentMap } from '@/models/documents'
import type { Diagnostic } from '@/models/diagnostics'
import type { MapEntity } from '@/models/map'
import type { MapEditorController } from '@/features/map-editor'
import type {
  ImportConflict,
  ImportConflictReason,
  ImportResult,
  LocalRepository,
  StorageDiagnostic,
} from '@/storage/repository'
import { useEditorStore } from '@/state/editorStore'
import {
  createDefaultMapRepository,
  createNewMapEntity,
  formatMapDocument,
  loadStoredMaps,
  parseMapImportJson,
  triggerJsonDownload,
  type NewMapInput,
} from './map-document-adapter'

export interface MapDocumentsNotice {
  tone: 'info' | 'success' | 'warning' | 'error'
  message: string
  issues?: FormatIssue[]
  diagnostics?: Diagnostic[]
}

export type PendingMapReplacement =
  | { kind: 'create'; map: MapEntity }
  | { kind: 'open'; map: MapEntity }
  | { kind: 'import'; document: ExchangeDocumentMap; fileName: string }

function conflictMessage(reason: ImportConflictReason): string {
  switch (reason) {
    case 'exists':
      return 'Карта с таким ID уже есть в локальном хранилище'
    case 'changed':
      return 'Сохранённая карта изменилась — требуется подтверждение актуального снимка'
    case 'deleted':
      return 'Сохранённая карта была удалена — требуется подтверждение импорта'
  }
}

export interface UseMapDocumentsOptions {
  repository?: LocalRepository
}

export function useMapDocuments(
  editor: MapEditorController,
  options: UseMapDocumentsOptions = {},
) {
  const [repository] = useState(() => options.repository ?? createDefaultMapRepository())
  const [storedMaps, setStoredMaps] = useState<MapEntity[]>([])
  const [storageDiagnostics, setStorageDiagnostics] = useState<StorageDiagnostic[]>([])
  const [storedIds, setStoredIds] = useState<Set<string>>(() => new Set())
  const storedIdsRef = useRef<Set<string>>(new Set())
  const [loadingMaps, setLoadingMaps] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<MapDocumentsNotice | null>(null)
  const [pendingReplacement, setPendingReplacement] =
    useState<PendingMapReplacement | null>(null)
  const pendingImport = useEditorStore((state) => state.pendingImport)

  const updateStoredIds = useCallback((ids: Set<string>) => {
    storedIdsRef.current = ids
    setStoredIds(ids)
  }, [])

  const refreshMaps = useCallback(async (): Promise<void> => {
    setLoadingMaps(true)
    try {
      const snapshot = await loadStoredMaps(repository)
      setStoredMaps(snapshot.maps)
      setStorageDiagnostics(snapshot.diagnostics)
      updateStoredIds(new Set(snapshot.maps.map((map) => map.id)))
    } catch (error) {
      setStorageDiagnostics([])
      setNotice({
        tone: 'error',
        message: `Не удалось прочитать локальное хранилище: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    } finally {
      setLoadingMaps(false)
    }
  }, [repository, updateStoredIds])

  useEffect(() => {
    void refreshMaps()
  }, [refreshMaps])

  const hasUnsavedChanges = (() => {
    const map = editor.map
    if (!map) return false
    return editor.dirty || !storedIds.has(map.id)
  })()

  const openImportedMap = useCallback(
    (map: MapEntity, message: string, diagnostics: Diagnostic[] = []): void => {
      useEditorStore.getState().openMapDraft(map)
      setNotice({
        tone: diagnostics.length > 0 ? 'warning' : 'success',
        message,
        ...(diagnostics.length > 0 ? { diagnostics } : {}),
      })
    },
    [],
  )

  const handleImportResult = useCallback(
    async (result: ImportResult): Promise<void> => {
      if (result.status === 'imported') {
        if (result.document.kind !== 'map') {
          setNotice({ tone: 'error', message: 'Ожидался документ карты' })
          return
        }
        await refreshMaps()
        openImportedMap(
          result.entity as MapEntity,
          `Карта «${result.entity.name}» импортирована из JSON`,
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
    [openImportedMap, refreshMaps],
  )

  const executeAction = useCallback(
    async (action: PendingMapReplacement): Promise<void> => {
      if (action.kind === 'create') {
        useEditorStore.getState().openMapDraft(action.map)
        setNotice({ tone: 'info', message: `Создана карта «${action.map.name}»` })
        return
      }
      if (action.kind === 'open') {
        useEditorStore.getState().openMapDraft(action.map)
        setNotice({ tone: 'success', message: `Открыта карта «${action.map.name}»` })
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
    [handleImportResult, repository],
  )

  const requestReplacement = useCallback(
    (action: PendingMapReplacement): void => {
      const map = editor.map
      const dirtyNow =
        map !== null && (editor.dirty || !storedIdsRef.current.has(map.id))
      if (dirtyNow) {
        setPendingReplacement(action)
        return
      }
      void executeAction(action)
    },
    [editor, executeAction],
  )

  const confirmPendingReplacement = useCallback((): void => {
    const action = pendingReplacement
    setPendingReplacement(null)
    if (action) void executeAction(action)
  }, [executeAction, pendingReplacement])

  const cancelPendingReplacement = useCallback((): void => {
    setPendingReplacement(null)
  }, [])

  const createMap = useCallback(
    (input: NewMapInput): boolean => {
      const existing = new Set<string>(storedIdsRef.current)
      const currentId = editor.map?.id
      if (currentId) existing.add(currentId)
      const created = createNewMapEntity(input, existing)
      if (!created.ok) {
        setNotice({ tone: 'error', message: 'Не удалось создать карту', issues: created.issues })
        return false
      }
      requestReplacement({ kind: 'create', map: created.map })
      return true
    },
    [editor, requestReplacement],
  )

  const openStoredMap = useCallback(
    (map: MapEntity): void => {
      requestReplacement({ kind: 'open', map: structuredClone(map) })
    },
    [requestReplacement],
  )

  const importMapJson = useCallback(
    (json: string, fileName: string): boolean => {
      const parsed = parseMapImportJson(json)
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

  const importMapFile = useCallback(
    async (file: File): Promise<void> => {
      try {
        const text = await file.text()
        importMapJson(text, file.name)
      } catch (error) {
        setNotice({
          tone: 'error',
          message: `Не удалось прочитать файл: ${
            error instanceof Error ? error.message : 'неизвестная ошибка'
          }`,
        })
      }
    },
    [importMapJson],
  )

  const resolveImportConflict = useCallback(
    async (decision: 'replace' | 'cancel'): Promise<void> => {
      if (decision === 'cancel') {
        await useEditorStore.getState().resolveImportConflict(repository, 'cancel')
        setNotice({ tone: 'info', message: 'Импорт отменён, сохранённая карта не изменена' })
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

  const saveCurrentMap = useCallback(async (): Promise<void> => {
    const map = editor.map
    if (!map) {
      setNotice({ tone: 'warning', message: 'Карта не открыта' })
      return
    }
    const validation = editor.validation
    if (validation && !validation.valid) {
      setNotice({
        tone: 'error',
        message: 'Карта содержит геометрические или структурные ошибки и не может быть сохранена',
      })
      return
    }
    setBusy(true)
    try {
      const result = await useEditorStore.getState().saveMapDraft(repository)
      if (result.status === 'saved') {
        await refreshMaps()
        setNotice({
          tone: 'success',
          message: `Карта «${result.entity.name}» сохранена в IndexedDB`,
        })
      } else if (result.status === 'invalid') {
        setNotice({
          tone: 'error',
          message: 'Черновик карты не прошёл проверку схемы',
          issues: result.issues,
        })
      } else {
        setNotice({ tone: 'warning', message: 'Карта не открыта' })
      }
    } catch (error) {
      setNotice({
        tone: 'error',
        message: `Не удалось сохранить карту: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    } finally {
      setBusy(false)
    }
  }, [editor, refreshMaps, repository])

  const downloadCurrentMap = useCallback((): void => {
    const map = editor.map
    if (!map) {
      setNotice({ tone: 'warning', message: 'Карта не открыта' })
      return
    }
    const formatted = formatMapDocument(map)
    if (!formatted.ok) {
      setNotice({
        tone: 'error',
        message: 'Карта не прошла проверку формата для скачивания JSON',
        issues: formatted.issues,
      })
      return
    }
    try {
      triggerJsonDownload(formatted.fileName, formatted.json)
      setNotice({
        tone: 'success',
        message: `JSON карты скачан: ${formatted.fileName}`,
      })
    } catch (error) {
      setNotice({
        tone: 'error',
        message: `Не удалось скачать JSON: ${
          error instanceof Error ? error.message : 'неизвестная ошибка'
        }`,
      })
    }
  }, [editor])

  const dismissNotice = useCallback((): void => {
    setNotice(null)
  }, [])

  return {
    repository,
    storedMaps,
    storageDiagnostics,
    loadingMaps,
    busy,
    notice,
    dismissNotice,
    pendingReplacement,
    pendingImport: pendingImport as ImportConflict | null,
    hasUnsavedChanges,
    refreshMaps,
    createMap,
    openStoredMap,
    importMapJson,
    importMapFile,
    saveCurrentMap,
    downloadCurrentMap,
    confirmPendingReplacement,
    cancelPendingReplacement,
    resolveImportConflict,
  }
}

export type MapDocumentsController = ReturnType<typeof useMapDocuments>
