import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Vec2 } from '@/models/common'
import { MapSchema, type MapEntity } from '@/models/map'
import type { CanvasPointerEvent } from '@/renderer/camera-controller'
import { useEditorStore } from '@/state/editorStore'
import { makeMap, MAP_ID } from '@/test/fixtures'
import { useMapEditor } from './use-map-editor'

function pointerEvent(world: Vec2): CanvasPointerEvent {
  return {
    pointerId: 1,
    button: 0,
    buttons: 1,
    clientX: world.x * 10,
    clientY: world.y * 10,
    screen: { x: world.x * 10, y: world.y * 10 },
    world,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    originalEvent: { timeStamp: 1000, preventDefault: () => {} } as unknown as PointerEvent,
  }
}

beforeEach(() => {
  useEditorStore.getState().clearMapDraft()
  useEditorStore.getState().clearGroupDraft()
  useEditorStore.getState().clearScheduleDraft()
  useEditorStore.getState().clearImportConflict()
})

afterEach(() => {
  cleanup()
})

describe('подключение редактора карт к Zustand и MapCanvas', () => {
  it('правит существующий черновик карты через общий слот и не создаёт вторую копию', () => {
    const initial = makeMap()
    useEditorStore.getState().openMapDraft(initial)
    const { result } = renderHook(() => useMapEditor({ attachKeyboard: false }))
    const editor = result.current

    expect(editor.map?.id).toBe(MAP_ID)
    expect(editor.dirty).toBe(false)
    expect(editor.toolHandlers.onPointerDown).toBeTypeOf('function')

    act(() => {
      editor.startPointTool('Новая точка')
      editor.toolHandlers.onPointerDown?.(pointerEvent({ x: 12.4, y: 13.6 }))
    })

    const draft = useEditorStore.getState().maps.draft
    expect(draft?.points).toHaveLength(3)
    expect(draft?.points.at(-1)).toMatchObject({
      name: 'Новая точка',
      position: { x: 12, y: 14 },
    })
    expect(editor.map).toBe(draft)
    expect(editor.dirty).toBe(true)
    expect(useEditorStore.getState().maps.original?.points).toHaveLength(2)
    expect(editor.canUndo).toBe(true)

    act(() => {
      editor.undo()
    })
    expect(useEditorStore.getState().maps.draft?.points).toHaveLength(2)
    expect(editor.dirty).toBe(false)
    expect(editor.canRedo).toBe(true)
  })

  it('сбрасывает историю при открытии другой карты через Zustand', () => {
    useEditorStore.getState().openMapDraft(makeMap())
    const { result } = renderHook(() => useMapEditor({ attachKeyboard: false }))
    const editor = result.current

    act(() => {
      editor.updatePointName('point-start', 'Изменено')
    })
    expect(editor.canUndo).toBe(true)

    act(() => {
      useEditorStore.getState().openMapDraft(makeMap({ id: 'map-2' }))
    })
    expect(result.current.map?.id).toBe('map-2')
    expect(result.current.canUndo).toBe(false)
    expect(result.current.canRedo).toBe(false)
    expect(result.current.selection).toBeNull()
  })

  it('подключает клавиатуру, уважая поля ввода и черновик', () => {
    useEditorStore.getState().openMapDraft(makeMap())
    const { result } = renderHook(() => useMapEditor())
    const editor = result.current

    act(() => {
      editor.startObstacleTool(false)
      editor.addObstacleVertex({ x: 10, y: 10 })
    })
    expect(editor.mode).toBe('create-obstacle')

    const input = document.createElement('input')
    document.body.appendChild(input)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(editor.mode).toBe('create-obstacle')
    input.remove()

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(editor.mode).toBe('select')
    expect(editor.obstacleDraft).toBeNull()
  })

  it('при размонтировании синхронно отменяет перенос и не пишет по позднему blur', () => {
    useEditorStore.getState().openMapDraft(makeMap())
    const { result, unmount } = renderHook(() => useMapEditor({ attachKeyboard: false }))
    const editor = result.current

    act(() => {
      editor.toolHandlers.onPointerDown?.(pointerEvent({ x: 20, y: 20 }))
      editor.updateDrag({ x: 24, y: 23 })
    })
    expect(useEditorStore.getState().maps.draft?.points[1]?.position).toEqual({
      x: 24,
      y: 23,
    })

    act(() => {
      unmount()
    })
    expect(useEditorStore.getState().maps.draft?.points[1]?.position).toEqual({
      x: 20,
      y: 20,
    })
    expect(editor.dragging).toBeNull()

    window.dispatchEvent(new Event('blur'))
    expect(useEditorStore.getState().maps.draft?.points[1]?.position).toEqual({
      x: 20,
      y: 20,
    })
    expect(useEditorStore.getState().maps.dirty).toBe(false)
  })

  it('undo к сохранённому снимку с иным порядком ключей снимает dirty', async () => {
    const map = makeMap()
    const reordered: MapEntity = {
      points: map.points,
      obstacles: map.obstacles,
      bounds: map.bounds,
      name: map.name,
      id: map.id,
    }
    useEditorStore.getState().openMapDraft(reordered)
    const { result } = renderHook(() => useMapEditor({ attachKeyboard: false }))
    const editor = result.current

    act(() => {
      editor.updatePointName('point-start', 'Saved A')
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const saving = useEditorStore.getState().saveMapDraft({
      saveMap: async (submitted) => {
        await gate
        return MapSchema.parse(submitted)
      },
    })
    act(() => {
      editor.updatePointName('point-start', 'Unsaved B')
    })
    await act(async () => {
      release()
      expect((await saving).status).toBe('saved')
    })
    expect(editor.map?.points[0]?.name).toBe('Unsaved B')
    expect(editor.hasUnsavedChanges).toBe(true)

    act(() => {
      expect(editor.undo()).toBe(true)
    })
    expect(editor.map?.points[0]?.name).toBe('Saved A')
    expect(useEditorStore.getState().maps.draft).toEqual(
      useEditorStore.getState().maps.original,
    )
    expect(Object.keys(editor.map!)).not.toEqual(
      Object.keys(useEditorStore.getState().maps.original!),
    )
    expect(useEditorStore.getState().maps.dirty).toBe(false)
    expect(editor.hasUnsavedChanges).toBe(false)

    act(() => {
      expect(editor.redo()).toBe(true)
    })
    expect(editor.map?.points[0]?.name).toBe('Unsaved B')
    expect(editor.hasUnsavedChanges).toBe(true)
  })

  it('явное повторное открытие того же содержимого начинает свежий сеанс', async () => {
    useEditorStore.getState().openMapDraft(makeMap())
    const { result } = renderHook(() => useMapEditor({ attachKeyboard: false }))
    const editor = result.current

    act(() => {
      editor.updatePointName('point-start', 'Правка')
    })
    await act(async () => {
      const saved = await useEditorStore.getState().saveMapDraft({
        saveMap: async (map) => MapSchema.parse(map),
      })
      expect(saved.status).toBe('saved')
    })
    expect(editor.canUndo).toBe(true)

    act(() => {
      editor.startObstacleTool(false)
      editor.addObstacleVertex({ x: 10, y: 10 })
      editor.addObstacleVertex({ x: 20, y: 10 })
    })
    const reopened = structuredClone(useEditorStore.getState().maps.draft!)
    act(() => {
      useEditorStore.getState().openMapDraft(reopened)
    })

    expect(result.current.mode).toBe('select')
    expect(result.current.obstacleDraft).toBeNull()
    expect(result.current.selection).toBeNull()
    expect(result.current.canUndo).toBe(false)
    expect(result.current.canRedo).toBe(false)
    expect(result.current.hasUnsavedChanges).toBe(false)
  })

  it('сохранение в том же слоте с иным порядком ключей сохраняет историю и черновик контура', async () => {
    const map = makeMap()
    const reordered: MapEntity = {
      points: map.points,
      obstacles: map.obstacles,
      bounds: map.bounds,
      name: map.name,
      id: map.id,
    }
    useEditorStore.getState().openMapDraft(reordered)
    const { result } = renderHook(() => useMapEditor({ attachKeyboard: false }))
    const editor = result.current

    act(() => {
      editor.updatePointName('point-start', 'Правка')
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const saving = useEditorStore.getState().saveMapDraft({
      saveMap: async (submitted) => {
        await gate
        return MapSchema.parse(submitted)
      },
    })
    act(() => {
      editor.startObstacleTool(false)
      editor.addObstacleVertex({ x: 10, y: 10 })
      editor.addObstacleVertex({ x: 20, y: 10 })
    })
    const draftBeforeSave = useEditorStore.getState().maps.draft!
    expect(editor.obstacleDraft?.vertices).toHaveLength(2)

    await act(async () => {
      release()
      expect((await saving).status).toBe('saved')
    })

    expect(useEditorStore.getState().maps.draft).toEqual(draftBeforeSave)
    expect(Object.keys(useEditorStore.getState().maps.draft!)).not.toEqual(
      Object.keys(draftBeforeSave),
    )
    expect(result.current.mode).toBe('create-obstacle')
    expect(result.current.obstacleDraft?.vertices).toHaveLength(2)
    expect(result.current.canUndo).toBe(false)
    expect(result.current.hasUnsavedChanges).toBe(false)
    expect(Object.keys(useEditorStore.getState().maps.draft!)).toEqual([
      'id',
      'name',
      'bounds',
      'obstacles',
      'points',
    ])

    act(() => {
      expect(result.current.cancelObstacleDraft()).toBe(true)
    })
    expect(result.current.canUndo).toBe(true)
    act(() => {
      expect(result.current.undo()).toBe(true)
    })
    expect(result.current.map?.points[0]?.name).toBe('Вход')
    expect(result.current.hasUnsavedChanges).toBe(true)
  })
})
