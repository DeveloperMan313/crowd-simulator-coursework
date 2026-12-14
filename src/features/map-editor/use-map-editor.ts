import { useEffect, useState } from 'react'
import { useEditorStore } from '@/state/editorStore'
import { MapEditorController } from './map-editor'
import type { MapEditorOptions } from './types'
import { createZustandMapEditorBinding } from './zustand-binding'

export interface UseMapEditorOptions extends MapEditorOptions {
  /** Подключить обработчик клавиш к window (по умолчанию true). */
  attachKeyboard?: boolean
}

/**
 * React-адаптер редактора карт.
 * Возвращает стабильный экземпляр контроллера, чьи геттеры читают актуальное
 * состояние Zustand, а `toolHandlers` напрямую передаются в `<MapCanvas>`.
 * Компонент перерисовывается при изменении черновика карты и состояния редактора.
 */
export function useMapEditor(options: UseMapEditorOptions = {}): MapEditorController {
  const [editor] = useState(
    () =>
      new MapEditorController(createZustandMapEditorBinding(), {
        snapToGrid: options.snapToGrid,
        gridStepMeters: options.gridStepMeters,
        hitTolerancePixels: options.hitTolerancePixels,
        viewZoom: options.viewZoom,
        obstacleClosedSetting: options.obstacleClosedSetting,
        generateId: options.generateId,
      }),
  )
  const [, setRevision] = useState(0)
  const mapsSlot = useEditorStore((state) => state.maps)

  useEffect(() => {
    return editor.subscribe(() => {
      setRevision((revision) => revision + 1)
    })
  }, [editor])

  useEffect(() => {
    editor.observeStorageChange()
  }, [editor, mapsSlot])

  useEffect(() => {
    if (options.attachKeyboard === false) return
    const listener = (event: KeyboardEvent): void => {
      editor.handleKeyDown(event)
    }
    window.addEventListener('keydown', listener)
    return () => {
      window.removeEventListener('keydown', listener)
    }
  }, [editor, options.attachKeyboard])

  useEffect(() => {
    return () => {
      editor.dispose()
    }
  }, [editor])

  // Синхронизируем сброс истории до того, как потребитель прочитает геттеры.
  void editor.map
  return editor
}
