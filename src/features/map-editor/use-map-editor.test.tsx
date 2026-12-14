import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Vec2 } from '@/models/common'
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
})
