import { create } from 'zustand'
import { formatZodIssues, type FormatIssue } from '@/models/documents'
import { GroupSchema, type GroupEntity } from '@/models/group'
import { MapSchema, type MapEntity } from '@/models/map'
import { ScheduleSchema, type ScheduleEntity } from '@/models/schedule'
import type {
  ImportConflict,
  ImportResult,
  LocalRepository,
} from '@/storage/repository'

export interface DraftSlot<T> {
  original: T | null
  draft: T | null
  dirty: boolean
}

export type SaveDraftResult<T> =
  | { status: 'saved'; entity: T }
  | { status: 'invalid'; issues: FormatIssue[] }
  | { status: 'empty' }

export type ScheduleSavePreparation =
  | { ok: true }
  | { ok: false; result: SaveDraftResult<ScheduleEntity> }

export interface EditorState {
  maps: DraftSlot<MapEntity>
  /** Поколение слота карты: меняется при явном открытии, сбросе и закрытии. */
  mapsGeneration: number
  groups: DraftSlot<GroupEntity>
  schedules: DraftSlot<ScheduleEntity>
  /** Поколение слота расписания: меняется при открытии, сбросе и закрытии. */
  schedulesGeneration: number
  pendingImport: ImportConflict | null

  openMapDraft: (map: MapEntity) => void
  updateMapDraft: (updater: (draft: MapEntity) => MapEntity) => void
  revertMapDraft: () => void
  clearMapDraft: () => void
  saveMapDraft: (
    repository: Pick<LocalRepository, 'saveMap'>,
  ) => Promise<SaveDraftResult<MapEntity>>

  openGroupDraft: (group: GroupEntity) => void
  updateGroupDraft: (updater: (draft: GroupEntity) => GroupEntity) => void
  revertGroupDraft: () => void
  clearGroupDraft: () => void
  saveGroupDraft: (
    repository: Pick<LocalRepository, 'saveGroup'>,
  ) => Promise<SaveDraftResult<GroupEntity>>

  openScheduleDraft: (schedule: ScheduleEntity) => void
  updateScheduleDraft: (updater: (draft: ScheduleEntity) => ScheduleEntity) => void
  revertScheduleDraft: () => void
  clearScheduleDraft: () => void
  saveScheduleDraft: (
    repository: Pick<LocalRepository, 'saveSchedule'>,
  ) => Promise<SaveDraftResult<ScheduleEntity>>
  /**
   * Ставит в общую очередь снимок на момент клика и выполняет подготовку
   * (чтение ссылок и проверки) внутри очереди перед записью.
   */
  saveScheduleDraftSnapshot: (
    repository: Pick<LocalRepository, 'saveSchedule'>,
    snapshot: ScheduleEntity,
    prepare: () => Promise<ScheduleSavePreparation>,
  ) => Promise<SaveDraftResult<ScheduleEntity>>
  /**
   * Актуализирует базу отката после импорта того же ID только для того же
   * поколения открытого слота и сохраняет живую правку.
   */
  syncScheduleBaseFromImported: (
    imported: ScheduleEntity,
    expectedGeneration: number,
  ) => boolean

  holdImportConflict: (conflict: ImportConflict) => void
  clearImportConflict: () => void
  resolveImportConflict: (
    repository: Pick<LocalRepository, 'importDocument'>,
    decision: 'replace' | 'cancel',
  ) => Promise<ImportResult | null>
}

type DraftKey = 'maps' | 'groups' | 'schedules'

interface DraftTracker {
  generation: number
  nextSaveSeq: number
  lastAppliedSeq: number
}

// Поколение меняется при открытии, сбросе и закрытии слота. Завершение записи
// применяется только к тому же поколению, чтобы не откатить более новое состояние.
// Номер сохранения фиксирует порядок команд пользователя независимо от порядка
// доставки асинхронных ответов.
const draftTrackers: Record<DraftKey, DraftTracker> = {
  maps: { generation: 0, nextSaveSeq: 0, lastAppliedSeq: 0 },
  groups: { generation: 0, nextSaveSeq: 0, lastAppliedSeq: 0 },
  schedules: { generation: 0, nextSaveSeq: 0, lastAppliedSeq: 0 },
}

let importConflictGeneration = 0

type SaveDocumentKind = 'map' | 'group' | 'schedule'

// Очередь по типу и ID документа сериализует сами записи, даже если команды
// используют разные экземпляры репозитория или соединения одной базы.
const documentSaveQueues = new Map<string, Promise<void>>()

function enqueueDocumentSave<T>(
  kind: SaveDocumentKind,
  id: string,
  task: () => Promise<T>,
): Promise<T> {
  const key = `${kind}:${id}`
  const previous = documentSaveQueues.get(key)
  const result = previous === undefined ? task() : previous.then(task)
  let tail: Promise<void>
  tail = result.then(
    () => {
      if (documentSaveQueues.get(key) === tail) documentSaveQueues.delete(key)
    },
    () => {
      if (documentSaveQueues.get(key) === tail) documentSaveQueues.delete(key)
    },
  )
  documentSaveQueues.set(key, tail)
  return result
}

function startDraftGeneration(key: DraftKey): number {
  const tracker = draftTrackers[key]
  tracker.generation += 1
  tracker.nextSaveSeq = 0
  tracker.lastAppliedSeq = 0
  return tracker.generation
}

function beginDraftSave(key: DraftKey): { generation: number; seq: number } {
  const tracker = draftTrackers[key]
  tracker.nextSaveSeq += 1
  return { generation: tracker.generation, seq: tracker.nextSaveSeq }
}

function startImportConflictGeneration(): number {
  importConflictGeneration += 1
  return importConflictGeneration
}

function cloneValue<T>(value: T): T {
  return structuredClone(value)
}

/** Сериализация для сравнения черновика без зависимости от порядка ключей. */
function semanticJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(semanticJson).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const entries = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${semanticJson(record[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

function emptySlot<T>(): DraftSlot<T> {
  return { original: null, draft: null, dirty: false }
}

function openSlot<T>(value: T): DraftSlot<T> {
  const original = cloneValue(value)
  return { original, draft: cloneValue(original), dirty: false }
}

function updateSlot<T>(slot: DraftSlot<T>, updater: (draft: T) => T): DraftSlot<T> {
  if (slot.draft === null) {
    throw new Error('Черновик не открыт')
  }
  const candidate = updater(cloneValue(slot.draft))
  const dirty =
    slot.original === null || semanticJson(slot.original) !== semanticJson(candidate)
  return { ...slot, draft: candidate, dirty }
}

function applySavedSlot<T>(
  slot: DraftSlot<T>,
  saved: T,
  submittedDraftJson: string,
): DraftSlot<T> {
  const savedCopy = cloneValue(saved)
  if (slot.draft === null) {
    return { original: savedCopy, draft: null, dirty: false }
  }
  if (semanticJson(slot.draft) === submittedDraftJson) {
    return { original: savedCopy, draft: cloneValue(savedCopy), dirty: false }
  }
  return {
    original: savedCopy,
    draft: slot.draft,
    dirty: semanticJson(slot.draft) !== semanticJson(savedCopy),
  }
}

function applySaveResult<T>(
  tracker: DraftTracker,
  generation: number,
  seq: number,
  saved: T,
  submittedDraftJson: string,
  current: DraftSlot<T>,
): DraftSlot<T> | null {
  if (tracker.generation !== generation || seq <= tracker.lastAppliedSeq) {
    return null
  }
  tracker.lastAppliedSeq = seq
  return applySavedSlot(current, saved, submittedDraftJson)
}

export const useEditorStore = create<EditorState>()((set, get) => ({
  maps: emptySlot<MapEntity>(),
  mapsGeneration: 0,
  groups: emptySlot<GroupEntity>(),
  schedules: emptySlot<ScheduleEntity>(),
  schedulesGeneration: 0,
  pendingImport: null,

  openMapDraft: (map) => {
    const generation = startDraftGeneration('maps')
    set({ maps: openSlot(map), mapsGeneration: generation })
  },
  updateMapDraft: (updater) =>
    set((state) => ({ maps: updateSlot(state.maps, updater) })),
  revertMapDraft: () => {
    const generation = startDraftGeneration('maps')
    set((state) => ({
      maps:
        state.maps.original === null
          ? emptySlot<MapEntity>()
          : openSlot(state.maps.original),
      mapsGeneration: generation,
    }))
  },
  clearMapDraft: () => {
    const generation = startDraftGeneration('maps')
    set({ maps: emptySlot<MapEntity>(), mapsGeneration: generation })
  },
  saveMapDraft: async (repository) => {
    const { draft } = get().maps
    if (draft === null) return { status: 'empty' }
    const parsed = MapSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const submittedDraftJson = semanticJson(draft)
    const submitted = cloneValue(parsed.data)
    const tracker = draftTrackers.maps
    const { generation, seq } = beginDraftSave('maps')
    const saved = await enqueueDocumentSave('map', submitted.id, () =>
      repository.saveMap(cloneValue(submitted)),
    )
    if (tracker.generation !== generation || seq <= tracker.lastAppliedSeq) {
      return { status: 'saved', entity: saved }
    }
    set((state) => {
      const maps = applySaveResult(
        tracker,
        generation,
        seq,
        saved,
        submittedDraftJson,
        state.maps,
      )
      return maps === null ? state : { maps }
    })
    return { status: 'saved', entity: saved }
  },

  openGroupDraft: (group) => {
    startDraftGeneration('groups')
    set({ groups: openSlot(group) })
  },
  updateGroupDraft: (updater) =>
    set((state) => ({ groups: updateSlot(state.groups, updater) })),
  revertGroupDraft: () => {
    startDraftGeneration('groups')
    set((state) => ({
      groups:
        state.groups.original === null
          ? emptySlot<GroupEntity>()
          : openSlot(state.groups.original),
    }))
  },
  clearGroupDraft: () => {
    startDraftGeneration('groups')
    set({ groups: emptySlot<GroupEntity>() })
  },
  saveGroupDraft: async (repository) => {
    const { draft } = get().groups
    if (draft === null) return { status: 'empty' }
    const parsed = GroupSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const submittedDraftJson = semanticJson(draft)
    const submitted = cloneValue(parsed.data)
    const tracker = draftTrackers.groups
    const { generation, seq } = beginDraftSave('groups')
    const saved = await enqueueDocumentSave('group', submitted.id, () =>
      repository.saveGroup(cloneValue(submitted)),
    )
    if (tracker.generation !== generation || seq <= tracker.lastAppliedSeq) {
      return { status: 'saved', entity: saved }
    }
    set((state) => {
      const groups = applySaveResult(
        tracker,
        generation,
        seq,
        saved,
        submittedDraftJson,
        state.groups,
      )
      return groups === null ? state : { groups }
    })
    return { status: 'saved', entity: saved }
  },

  openScheduleDraft: (schedule) => {
    const generation = startDraftGeneration('schedules')
    set({ schedules: openSlot(schedule), schedulesGeneration: generation })
  },
  updateScheduleDraft: (updater) =>
    set((state) => ({ schedules: updateSlot(state.schedules, updater) })),
  revertScheduleDraft: () => {
    const generation = startDraftGeneration('schedules')
    set((state) => ({
      schedules:
        state.schedules.original === null
          ? emptySlot<ScheduleEntity>()
          : openSlot(state.schedules.original),
      schedulesGeneration: generation,
    }))
  },
  clearScheduleDraft: () => {
    const generation = startDraftGeneration('schedules')
    set({ schedules: emptySlot<ScheduleEntity>(), schedulesGeneration: generation })
  },
  saveScheduleDraft: async (repository) => {
    const { draft } = get().schedules
    if (draft === null) return { status: 'empty' }
    const parsed = ScheduleSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const submittedDraftJson = semanticJson(draft)
    const submitted = cloneValue(parsed.data)
    const tracker = draftTrackers.schedules
    const { generation, seq } = beginDraftSave('schedules')
    const saved = await enqueueDocumentSave('schedule', submitted.id, () =>
      repository.saveSchedule(cloneValue(submitted)),
    )
    if (tracker.generation !== generation || seq <= tracker.lastAppliedSeq) {
      return { status: 'saved', entity: saved }
    }
    set((state) => {
      const schedules = applySaveResult(
        tracker,
        generation,
        seq,
        saved,
        submittedDraftJson,
        state.schedules,
      )
      return schedules === null ? state : { schedules }
    })
    return { status: 'saved', entity: saved }
  },
  saveScheduleDraftSnapshot: async (repository, snapshot, prepare) => {
    const parsed = ScheduleSchema.safeParse(snapshot)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const submittedDraftJson = semanticJson(snapshot)
    const submitted = cloneValue(parsed.data)
    const tracker = draftTrackers.schedules
    const { generation, seq } = beginDraftSave('schedules')
    return enqueueDocumentSave('schedule', submitted.id, async () => {
      const prepared = await prepare()
      if (!prepared.ok) return prepared.result
      const saved = await repository.saveSchedule(cloneValue(submitted))
      if (tracker.generation !== generation || seq <= tracker.lastAppliedSeq) {
        return { status: 'saved', entity: saved }
      }
      set((state) => {
        const schedules = applySaveResult(
          tracker,
          generation,
          seq,
          saved,
          submittedDraftJson,
          state.schedules,
        )
        return schedules === null ? state : { schedules }
      })
      return { status: 'saved', entity: saved }
    })
  },
  syncScheduleBaseFromImported: (imported, expectedGeneration) => {
    const state = get()
    if (state.schedulesGeneration !== expectedGeneration) return false
    const slot = state.schedules
    if (slot.draft === null || slot.draft.id !== imported.id) return false
    const savedCopy = cloneValue(imported)
    const same = semanticJson(slot.draft) === semanticJson(savedCopy)
    set({
      schedules: {
        original: savedCopy,
        draft: same ? cloneValue(savedCopy) : slot.draft,
        dirty: !same,
      },
    })
    return true
  },

  holdImportConflict: (conflict) => {
    startImportConflictGeneration()
    set({ pendingImport: conflict })
  },
  clearImportConflict: () => {
    startImportConflictGeneration()
    set({ pendingImport: null })
  },
  resolveImportConflict: async (repository, decision) => {
    const pending = get().pendingImport
    if (pending === null) return null
    const generation = startImportConflictGeneration()
    set({ pendingImport: null })
    if (decision === 'cancel') {
      return {
        status: 'cancelled',
        document: pending.document,
        kind: pending.kind,
        id: pending.id,
      }
    }
    const result = await repository.importDocument(pending.document, {
      conflict: 'replace',
      expectedExisting: pending.existing,
    })
    if (
      result.status === 'conflict' &&
      importConflictGeneration === generation
    ) {
      set({ pendingImport: result })
    }
    return result
  },
}))
