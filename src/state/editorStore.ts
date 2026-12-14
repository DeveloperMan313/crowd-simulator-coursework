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

function savedSlot<T>(value: T): DraftSlot<T> {
  const copy = cloneValue(value)
  return { original: copy, draft: cloneValue(copy), dirty: false }
}

export const useEditorStore = create<EditorState>()((set, get) => ({
  maps: emptySlot<MapEntity>(),
  groups: emptySlot<GroupEntity>(),
  schedules: emptySlot<ScheduleEntity>(),
  pendingImport: null,

  openMapDraft: (map) => set({ maps: openSlot(map) }),
  updateMapDraft: (updater) =>
    set((state) => ({ maps: updateSlot(state.maps, updater) })),
  revertMapDraft: () =>
    set((state) => ({
      maps:
        state.maps.original === null
          ? emptySlot<MapEntity>()
          : openSlot(state.maps.original),
    })),
  clearMapDraft: () => set({ maps: emptySlot<MapEntity>() }),
  saveMapDraft: async (repository) => {
    const { draft } = get().maps
    if (draft === null) return { status: 'empty' }
    const parsed = MapSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const saved = await repository.saveMap(parsed.data)
    set({ maps: savedSlot(saved) })
    return { status: 'saved', entity: saved }
  },

  openGroupDraft: (group) => set({ groups: openSlot(group) }),
  updateGroupDraft: (updater) =>
    set((state) => ({ groups: updateSlot(state.groups, updater) })),
  revertGroupDraft: () =>
    set((state) => ({
      groups:
        state.groups.original === null
          ? emptySlot<GroupEntity>()
          : openSlot(state.groups.original),
    })),
  clearGroupDraft: () => set({ groups: emptySlot<GroupEntity>() }),
  saveGroupDraft: async (repository) => {
    const { draft } = get().groups
    if (draft === null) return { status: 'empty' }
    const parsed = GroupSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const saved = await repository.saveGroup(parsed.data)
    set({ groups: savedSlot(saved) })
    return { status: 'saved', entity: saved }
  },

  openScheduleDraft: (schedule) => set({ schedules: openSlot(schedule) }),
  updateScheduleDraft: (updater) =>
    set((state) => ({ schedules: updateSlot(state.schedules, updater) })),
  revertScheduleDraft: () =>
    set((state) => ({
      schedules:
        state.schedules.original === null
          ? emptySlot<ScheduleEntity>()
          : openSlot(state.schedules.original),
    })),
  clearScheduleDraft: () => set({ schedules: emptySlot<ScheduleEntity>() }),
  saveScheduleDraft: async (repository) => {
    const { draft } = get().schedules
    if (draft === null) return { status: 'empty' }
    const parsed = ScheduleSchema.safeParse(draft)
    if (!parsed.success) {
      return { status: 'invalid', issues: formatZodIssues(parsed.error) }
    }
    const saved = await repository.saveSchedule(parsed.data)
    set({ schedules: savedSlot(saved) })
    return { status: 'saved', entity: saved }
  },

  holdImportConflict: (conflict) => set({ pendingImport: conflict }),
  clearImportConflict: () => set({ pendingImport: null }),
  resolveImportConflict: async (repository, decision) => {
    const pending = get().pendingImport
    if (pending === null) return null
    set({ pendingImport: null })
    return repository.importDocument(pending.document, { conflict: decision })
  },
}))
