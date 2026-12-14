import type { MapEntity } from '@/models/map'
import { useEditorStore, type EditorState } from '@/state/editorStore'
import { MapEditorController, type MapEditorBinding } from './map-editor'
import type { MapEditorOptions } from './types'

/** Минимальная часть Zustand-хранилища, нужная редактору карт. */
export interface MapEditorZustandStore {
  getState(): Pick<EditorState, 'maps' | 'updateMapDraft'> & {
    mapsGeneration?: number
  }
  subscribe(listener: () => void): () => void
}

/**
 * Связывает редактор с существующим черновиком карты в Zustand.
 * Карта не копируется в отдельное постоянное хранилище: чтение и запись
 * идут через `maps.draft` и `updateMapDraft`, поэтому `dirty` и сохранение
 * остаются общими для всего приложения.
 */
export function createZustandMapEditorBinding(
  store: MapEditorZustandStore = useEditorStore,
): MapEditorBinding {
  return {
    getMap: () => store.getState().maps.draft,
    setMap: (map: MapEntity) => {
      store.getState().updateMapDraft(() => map)
    },
    isDirty: () => store.getState().maps.dirty,
    getGeneration: () => store.getState().mapsGeneration,
  }
}

export function createZustandMapEditor(
  store: MapEditorZustandStore = useEditorStore,
  options: MapEditorOptions = {},
): MapEditorController {
  return new MapEditorController(createZustandMapEditorBinding(store), options)
}
