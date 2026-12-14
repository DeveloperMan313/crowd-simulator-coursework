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

export interface EditorState {
  maps: DraftSlot<MapEntity>
  groups: DraftSlot<GroupEntity>
  schedules: DraftSlot<ScheduleEntity>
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

  holdImportConflict: (conflict: ImportConflict) => void
  clearImportConflict: () => void
  resolveImportConflict: (
    repository: Pick<LocalRepository, 'importDocument'>,
    decision: 'replace' | 'cancel',
  ) => Promise<ImportResult | null>
}

type DraftKey = 'maps' | 'groups' | 'schedules'

// Поколение меняется при открытии, сбросе и закрытии слота. Завершение записи
// применяется только к тому же поколению, чтобы не откатить более новое состояние.
const draftGenerations: Record<DraftKey, number> = {
  maps: 0,
  groups: 0,
  schedules: 0,
}

function startDraftGeneration(key: DraftKey): number {
  draftGenerations[key] += 1
  return draftGenerations[key]
}

function cloneValue<T>(value: T): T {
  return structuredClone(value)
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
    slot.original === null || JSON.stringify(slot.original) !== JSON.stringify(candidate)
  return { ...slot, draft: candidate, dirty }
}

function applySavedSlot<T>(
  slot: DraftSlot<T>,
  saved: T,
  submittedJson: string,
): DraftSlot<T> {
  const savedCopy = cloneValue(saved)
  if (slot.draft === null) {
    return { original: savedCopy, draft: null, dirty: false }
  }
  if (JSON.stringify(slot.draft) === submittedJson) {
    return { original: savedCopy, draft: cloneValue(savedCopy), dirty: false }
  }
  return {
    original: savedCopy,
    draft: slot.draft,
    dirty: JSON.stringify(slot.draft) !== JSON.stringify(savedCopy),
  }
}

export const useEditorStore = create<EditorState>()((set, get) => ({
  maps: emptySlot<MapEntity>(),
  groups: emptySlot<GroupEntity>(),
  schedules: emptySlot<ScheduleEntity>(),
  pendingImport: null,

  openMapDraft: (map) => {
    startDraftGeneration('maps')
    set({ maps: openSlot(map) })
  },
  updateMapDraft: (updater) =>
    set((state) => ({ maps: updateSlot(state.maps, updater) })),
  revertMapDraft: () => {
    startDraftGeneration('maps')
    set((state) => ({
      maps:
        state.maps.original === null
          ? emptySlot<MapEntity>()
          : openSlot(state.maps.original),
    }))
  },
  clearMapDraft: () => {
    startDraftGeneration('maps')
    set({ maps: emptySlot<MapEntity>() })
  },
  saveMapDraft: async (repository) => {
    const generation = draftGenerations.maps
    const { draft } = get().maps
    if (draft === null) return { status: 'empty' }
    const parsed = MapSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const submittedJson = JSON.stringify(parsed.data)
    const saved = await repository.saveMap(cloneValue(parsed.data))
    if (draftGenerations.maps !== generation) {
      return { status: 'saved', entity: saved }
    }
    set((state) => {
      if (draftGenerations.maps !== generation) return state
      return { maps: applySavedSlot(state.maps, saved, submittedJson) }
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
    const generation = draftGenerations.groups
    const { draft } = get().groups
    if (draft === null) return { status: 'empty' }
    const parsed = GroupSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const submittedJson = JSON.stringify(parsed.data)
    const saved = await repository.saveGroup(cloneValue(parsed.data))
    if (draftGenerations.groups !== generation) {
      return { status: 'saved', entity: saved }
    }
    set((state) => {
      if (draftGenerations.groups !== generation) return state
      return { groups: applySavedSlot(state.groups, saved, submittedJson) }
    })
    return { status: 'saved', entity: saved }
  },

  openScheduleDraft: (schedule) => {
    startDraftGeneration('schedules')
    set({ schedules: openSlot(schedule) })
  },
  updateScheduleDraft: (updater) =>
    set((state) => ({ schedules: updateSlot(state.schedules, updater) })),
  revertScheduleDraft: () => {
    startDraftGeneration('schedules')
    set((state) => ({
      schedules:
        state.schedules.original === null
          ? emptySlot<ScheduleEntity>()
          : openSlot(state.schedules.original),
    }))
  },
  clearScheduleDraft: () => {
    startDraftGeneration('schedules')
    set({ schedules: emptySlot<ScheduleEntity>() })
  },
  saveScheduleDraft: async (repository) => {
    const generation = draftGenerations.schedules
    const { draft } = get().schedules
    if (draft === null) return { status: 'empty' }
    const parsed = ScheduleSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const submittedJson = JSON.stringify(parsed.data)
    const saved = await repository.saveSchedule(cloneValue(parsed.data))
    if (draftGenerations.schedules !== generation) {
      return { status: 'saved', entity: saved }
    }
    set((state) => {
      if (draftGenerations.schedules !== generation) return state
      return { schedules: applySavedSlot(state.schedules, saved, submittedJson) }
    })
    return { status: 'saved', entity: saved }
  },

  holdImportConflict: (conflict) => set({ pendingImport: conflict }),
  clearImportConflict: () => set({ pendingImport: null }),
  resolveImportConflict: async (repository, decision) => {
    const pending = get().pendingImport
    if (pending === null) return null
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
    if (result.status === 'conflict') {
      set({ pendingImport: result })
    }
    return result
  },
}))
