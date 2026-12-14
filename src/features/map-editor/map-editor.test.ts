import { describe, expect, it, vi } from 'vitest'
import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import type { CanvasPointerEvent } from '@/renderer/camera-controller'
import { makeMap } from '@/test/fixtures'
import { createMapEditor, type MapEditorBinding } from './map-editor'

interface Harness {
  binding: MapEditorBinding
  open: (map: MapEntity | null) => void
  current: () => MapEntity | null
}

function createHarness(initial: MapEntity | null): Harness {
  let original = initial ? structuredClone(initial) : null
  let current = initial ? structuredClone(initial) : null
  const binding: MapEditorBinding = {
    getMap: () => current,
    setMap: (next) => {
      current = next
    },
    isDirty: () => JSON.stringify(current) !== JSON.stringify(original),
  }
  return {
    binding,
    current: () => current,
    open: (map) => {
      original = map ? structuredClone(map) : null
      current = map ? structuredClone(map) : null
    },
  }
}

interface PointerOptions {
  button?: number
  buttons?: number
  shiftKey?: boolean
  timeStamp?: number
  pointerId?: number
  screen?: Vec2
  detail?: number
  currentTarget?: EventTarget | null
}

function pointerEvent(world: Vec2, options: PointerOptions = {}): CanvasPointerEvent {
  const screen = options.screen ?? { x: world.x * 10, y: world.y * 10 }
  const timeStamp = options.timeStamp ?? 1000
  return {
    pointerId: options.pointerId ?? 1,
    button: options.button ?? 0,
    buttons: options.buttons ?? (options.button === 2 ? 2 : 1),
    clientX: screen.x,
    clientY: screen.y,
    screen,
    world,
    ctrlKey: false,
    shiftKey: options.shiftKey ?? false,
    altKey: false,
    metaKey: false,
    originalEvent: {
      timeStamp,
      detail: options.detail ?? 0,
      currentTarget: options.currentTarget ?? null,
      preventDefault: () => {},
    } as unknown as PointerEvent,
  }
}

function click(
  editor: ReturnType<typeof createMapEditor>,
  world: Vec2,
  options: PointerOptions = {},
): void {
  editor.toolHandlers.onPointerDown?.(pointerEvent(world, options))
}

describe('инструмент «Новое препятствие»', () => {
  it('фиксирует замкнутость при старте и не изменяет её переключением настройки', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    editor.setObstacleClosedSetting(true)
    editor.startObstacleTool()
    expect(editor.obstacleDraft?.closed).toBe(true)

    editor.setObstacleClosedSetting(false)
    expect(editor.obstacleDraft?.closed).toBe(true)
    expect(editor.obstacleClosedSetting).toBe(false)

    expect(editor.addObstacleVertex({ x: 10.2, y: 10.7 })).toBe(true)
    expect(editor.addObstacleVertex({ x: 12.3, y: 15.6 }, { shiftKey: true })).toBe(true)
    expect(editor.addObstacleVertex({ x: 20.4, y: 10.2 })).toBe(true)
    expect(editor.obstacleDraft?.vertices).toEqual([
      { x: 10, y: 11 },
      { x: 12.3, y: 15.6 },
      { x: 20, y: 10 },
    ])

    expect(editor.finishObstacleDraft()).toBe(true)
    expect(editor.mode).toBe('select')
    expect(editor.obstacleDraft).toBeNull()
    const selection = editor.selection
    expect(selection?.kind).toBe('obstacle')
    if (selection?.kind !== 'obstacle') return
    const created = editor.map?.obstacles.find((item) => item.id === selection.obstacleId)
    expect(created).toMatchObject({
      closed: true,
      vertices: [
        { x: 10, y: 11 },
        { x: 12.3, y: 15.6 },
        { x: 20, y: 10 },
      ],
    })
    expect(editor.dirty).toBe(true)
    expect(editor.hasUnsavedChanges).toBe(true)
    expect(editor.canUndo).toBe(true)

    expect(editor.undo()).toBe(true)
    expect(editor.map?.obstacles).toHaveLength(2)
    expect(editor.canRedo).toBe(true)
    expect(editor.redo()).toBe(true)
    expect(editor.map?.obstacles).toHaveLength(3)
  })

  it('ПКМ удаляет последнюю вершину, на пустом черновике отменяет режим', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    editor.startObstacleTool(false)
    click(editor, { x: 10, y: 10 })
    click(editor, { x: 20, y: 10 })
    expect(editor.obstacleDraft?.vertices).toHaveLength(2)

    click(editor, { x: 0, y: 0 }, { button: 2 })
    expect(editor.obstacleDraft?.vertices).toHaveLength(1)
    click(editor, { x: 0, y: 0 }, { button: 2 })
    expect(editor.obstacleDraft?.vertices).toHaveLength(0)
    expect(editor.mode).toBe('create-obstacle')

    click(editor, { x: 0, y: 0 }, { button: 2 })
    expect(editor.mode).toBe('select')
    expect(editor.obstacleDraft).toBeNull()
  })

  it('Esc отменяет черновик, Enter завершает только допустимый контур', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    editor.startObstacleTool(false)
    click(editor, { x: 10, y: 10 })
    const preventEscape = vi.fn()
    expect(
      editor.handleKeyDown({ key: 'Escape', preventDefault: preventEscape }),
    ).toBe(true)
    expect(preventEscape).toHaveBeenCalled()
    expect(editor.mode).toBe('select')
    expect(editor.obstacleDraft).toBeNull()

    editor.startObstacleTool(true)
    click(editor, { x: 10, y: 10 })
    click(editor, { x: 20, y: 10 })
    const preventEnter = vi.fn()
    expect(
      editor.handleKeyDown({ key: 'Enter', preventDefault: preventEnter }),
    ).toBe(true)
    expect(preventEnter).toHaveBeenCalled()
    expect(editor.mode).toBe('create-obstacle')
    expect(editor.issue?.code).toBe('INVALID_OBSTACLE')
    expect(editor.map?.obstacles).toHaveLength(2)

    click(editor, { x: 20, y: 20 })
    expect(editor.handleKeyDown({ key: 'Enter' })).toBe(true)
    expect(editor.mode).toBe('select')
    expect(editor.map?.obstacles).toHaveLength(3)
    expect(editor.map?.obstacles.at(-1)?.closed).toBe(true)
  })

  it('нативный двойной клик завершает контур без дубликата, а близкие одиночные клики — нет', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.startObstacleTool(true)

    click(editor, { x: 10, y: 10 }, { timeStamp: 100 })
    click(editor, { x: 20, y: 10 }, { timeStamp: 1000 })
    click(editor, { x: 20, y: 20 }, { timeStamp: 2000 })
    expect(editor.obstacleDraft?.vertices).toHaveLength(3)
    // Второй pointerdown двойного щелчка добавил совпадающую вершину.
    click(editor, { x: 20, y: 20 }, { timeStamp: 2050, detail: 2 })
    // До реального события dblclick контур ещё продолжается.
    expect(editor.mode).toBe('create-obstacle')
    expect(editor.obstacleDraft?.vertices).toHaveLength(4)
    expect(editor.handleDoubleClick()).toBe(true)

    expect(editor.mode).toBe('select')
    expect(editor.obstacleDraft).toBeNull()
    const created = editor.map?.obstacles.at(-1)
    expect(created?.vertices).toEqual([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
      { x: 20, y: 20 },
    ])

    const otherHarness = createHarness(makeMap())
    const otherEditor = createMapEditor(otherHarness.binding)
    otherEditor.startObstacleTool(false)
    click(otherEditor, { x: 20, y: 20 }, { timeStamp: 100, screen: { x: 0, y: 0 } })
    click(otherEditor, { x: 35, y: 35 }, { timeStamp: 110, screen: { x: 100, y: 0 }, detail: 2 })
    click(otherEditor, { x: 41, y: 35 }, { timeStamp: 120, screen: { x: 106, y: 0 } })
    expect(otherEditor.mode).toBe('create-obstacle')
    expect(otherEditor.obstacleDraft?.vertices).toHaveLength(3)
  })

  it('смещённый нативный двойной клик не оставляет вклад второго нажатия', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding, { snapToGrid: false })
    editor.startObstacleTool(false)

    click(editor, { x: 10, y: 10 })
    click(editor, { x: 20, y: 10 })
    // Первый клик двойного щелчка в новой позиции.
    click(editor, { x: 20.2, y: 10.1 })
    // Второй клик смещён ещё на пару пикселей; браузер прислал dblclick.
    click(editor, { x: 20.4, y: 10.15 }, { detail: 2 })
    expect(editor.obstacleDraft?.vertices).toHaveLength(4)
    expect(editor.handleDoubleClick()).toBe(true)

    expect(editor.mode).toBe('select')
    expect(editor.map?.obstacles.at(-1)?.vertices).toEqual([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
      { x: 20.2, y: 10.1 },
    ])

    const singlePressHarness = createHarness(makeMap())
    const singlePressEditor = createMapEditor(singlePressHarness.binding, {
      snapToGrid: false,
    })
    singlePressEditor.startObstacleTool(false)
    click(singlePressEditor, { x: 10, y: 10 })
    click(singlePressEditor, { x: 20, y: 10 })
    click(singlePressEditor, { x: 20.25, y: 10.1 }, { detail: 2 })
    expect(singlePressEditor.handleDoubleClick()).toBe(true)
    expect(singlePressEditor.map?.obstacles.at(-1)?.vertices).toEqual([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
    ])
  })

  it('на пороге минимума убирает второе нажатие и оставляет рисование активным при нехватке вершин', () => {
    const openHarness = createHarness(makeMap())
    const openEditor = createMapEditor(openHarness.binding, { snapToGrid: false })
    openEditor.startObstacleTool(false)
    click(openEditor, { x: 20, y: 20 })
    click(openEditor, { x: 20.25, y: 20.1 }, { detail: 2 })
    expect(openEditor.obstacleDraft?.vertices).toHaveLength(2)
    expect(openEditor.handleDoubleClick()).toBe(false)
    expect(openEditor.mode).toBe('create-obstacle')
    expect(openEditor.issue?.code).toBe('INVALID_OBSTACLE')
    expect(openEditor.obstacleDraft?.vertices).toEqual([{ x: 20, y: 20 }])
    expect(openEditor.map?.obstacles).toHaveLength(2)
    expect(openEditor.canUndo).toBe(false)
    expect(openEditor.dirty).toBe(false)

    const samePlaceHarness = createHarness(makeMap())
    const samePlaceEditor = createMapEditor(samePlaceHarness.binding, {
      snapToGrid: false,
    })
    samePlaceEditor.startObstacleTool(false)
    click(samePlaceEditor, { x: 20, y: 20 })
    click(samePlaceEditor, { x: 20, y: 20 }, { detail: 2 })
    expect(samePlaceEditor.handleDoubleClick()).toBe(false)
    expect(samePlaceEditor.mode).toBe('create-obstacle')
    expect(samePlaceEditor.obstacleDraft?.vertices).toEqual([{ x: 20, y: 20 }])
    expect(samePlaceEditor.map?.obstacles).toHaveLength(2)

    const closedHarness = createHarness(makeMap())
    const closedEditor = createMapEditor(closedHarness.binding, { snapToGrid: false })
    closedEditor.startObstacleTool(true)
    click(closedEditor, { x: 10, y: 10 })
    click(closedEditor, { x: 20, y: 20 })
    click(closedEditor, { x: 20.25, y: 20.1 }, { detail: 2 })
    expect(closedEditor.obstacleDraft?.vertices).toHaveLength(3)
    expect(closedEditor.handleDoubleClick()).toBe(false)
    expect(closedEditor.mode).toBe('create-obstacle')
    expect(closedEditor.obstacleDraft?.vertices).toEqual([
      { x: 10, y: 10 },
      { x: 20, y: 20 },
    ])
    expect(closedEditor.issue?.code).toBe('INVALID_OBSTACLE')
    expect(closedEditor.map?.obstacles).toHaveLength(2)
    expect(closedEditor.canUndo).toBe(false)

    // Продолжение после неудачного dblclick завершает контур обычным способом.
    click(closedEditor, { x: 30, y: 10 })
    expect(closedEditor.mode).toBe('create-obstacle')
    expect(closedEditor.finishObstacleDraft()).toBe(true)
    expect(closedEditor.map?.obstacles.at(-1)?.vertices).toEqual([
      { x: 10, y: 10 },
      { x: 20, y: 20 },
      { x: 30, y: 10 },
    ])
  })

  it('игнорирует dblclick вне черновика и не завершает по detail у pointerdown', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    expect(editor.handleDoubleClick()).toBe(false)

    editor.startObstacleTool(false)
    click(editor, { x: 10, y: 10 }, { detail: 2 })
    expect(editor.mode).toBe('create-obstacle')
    expect(editor.obstacleDraft?.vertices).toHaveLength(1)

    editor.cancelObstacleDraft()
    expect(editor.handleDoubleClick()).toBe(false)
  })

  it('разрешает самопересечения и пересечения с другими препятствиями', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.startObstacleTool(true)
    editor.addObstacleVertex({ x: 50, y: 10 })
    editor.addObstacleVertex({ x: 55, y: 15 })
    editor.addObstacleVertex({ x: 50, y: 15 })
    editor.addObstacleVertex({ x: 55, y: 10 })
    expect(editor.finishObstacleDraft()).toBe(true)
    expect(editor.validation?.valid).toBe(true)
    expect(editor.validation?.geometry.issues).toEqual([])
  })
})

describe('инструмент «Новая точка»', () => {
  it('принимает имя и ставит точку с привязкой, Shift временно её отключает', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    expect(editor.startPointTool('   ')).toBe(false)
    expect(editor.issue?.code).toBe('INVALID_NAME')

    expect(editor.startPointTool('  Вход 2  ')).toBe(true)
    expect(editor.pointTool?.name).toBe('Вход 2')
    expect(editor.snapToGrid).toBe(true)

    const result = editor.placePoint({ x: 12.3, y: 14.7 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.point).toMatchObject({
      name: 'Вход 2',
      position: { x: 12, y: 15 },
      room: { capacity: 500, throughput: 2 },
    })
    expect(editor.mode).toBe('select')
    expect(editor.selection).toEqual({ kind: 'point', pointId: result.point.id })
    expect(harness.current()?.points).toHaveLength(3)
    expect(editor.dirty).toBe(true)

    const shiftHarness = createHarness(makeMap())
    const shiftEditor = createMapEditor(shiftHarness.binding)
    shiftEditor.startPointTool('Без привязки')
    const shiftResult = shiftEditor.placePoint(
      { x: 12.3, y: 14.7 },
      { shiftKey: true },
    )
    expect(shiftResult.ok).toBe(true)
    if (shiftResult.ok) {
      expect(shiftResult.point.position).toEqual({ x: 12.3, y: 14.7 })
    }
    expect(shiftEditor.snapToGrid).toBe(true)
  })

  it('не ставит точку на препятствие, границу или вне карты', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.startPointTool('Проверка')
    const before = JSON.stringify(harness.current())

    const wall = editor.placePoint({ x: 35, y: 30 })
    expect(wall).toMatchObject({ ok: false, reason: 'WALL' })
    expect(editor.mode).toBe('create-point')
    expect(editor.issue?.code).toBe('WALL')

    const obstacle = editor.placePoint({ x: 62.5, y: 61.5 })
    expect(obstacle).toMatchObject({ ok: false, reason: 'OBSTACLE', obstacleId: 'obstacle-1' })
    const boundary = editor.placePoint({ x: 0, y: 10 })
    expect(boundary).toMatchObject({ ok: false, reason: 'MAP_BOUNDARY' })
    const outside = editor.placePoint({ x: -5, y: 10 })
    expect(outside).toMatchObject({ ok: false, reason: 'OUTSIDE_BOUNDS' })

    expect(JSON.stringify(harness.current())).toBe(before)
    expect(editor.canUndo).toBe(false)
    expect(editor.placePoint({ x: 12, y: 12 }).ok).toBe(true)
  })

  it('панорамирование и другие кнопки не считаются размещением', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.startPointTool('Точка')
    click(editor, { x: 12, y: 12 }, { button: 1 })
    click(editor, { x: 12, y: 12 }, { button: 2 })
    expect(harness.current()?.points).toHaveLength(2)
    expect(editor.mode).toBe('create-point')

    const prevent = vi.fn()
    expect(editor.handleKeyDown({ key: 'Escape', preventDefault: prevent })).toBe(true)
    expect(editor.mode).toBe('select')
    expect(editor.pointTool).toBeNull()
  })
})

describe('выбор, перемещение и правка объектов', () => {
  it('выбирает точки, препятствия и вершины по мировым координатам', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    expect(editor.selectAt({ x: 5.2, y: 5.1 }, { toleranceMeters: 0.5 })).toEqual({
      kind: 'point',
      pointId: 'point-start',
    })
    expect(editor.selectAt({ x: 30.1, y: 30.1 }, { toleranceMeters: 0.5 })).toEqual({
      kind: 'obstacle',
      obstacleId: 'wall-1',
      vertexIndex: 0,
    })
    expect(editor.selectAt({ x: 62.5, y: 61.5 }, { toleranceMeters: 0.5 })).toEqual({
      kind: 'obstacle',
      obstacleId: 'obstacle-1',
      vertexIndex: null,
    })
    expect(editor.selectAt({ x: 90, y: 90 }, { toleranceMeters: 0.5 })).toBeNull()
    expect(editor.selection).toBeNull()
  })

  it('группирует перетаскивание точки в одну запись undo и учитывает Shift', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.setViewZoom(10)

    click(editor, { x: 5, y: 5 })
    expect(editor.dragging?.target).toEqual({ kind: 'point', pointId: 'point-start' })
    expect(editor.updateDrag({ x: 7.4, y: 8.6 })).toBe(true)
    expect(editor.updateDrag({ x: 9.4, y: 11.6 })).toBe(true)
    expect(editor.map?.points[0]?.position).toEqual({ x: 9, y: 12 })
    editor.toolHandlers.onPointerUp?.(pointerEvent({ x: 9.4, y: 11.6 }))
    expect(editor.dragging).toBeNull()

    expect(editor.map?.points[0]?.position).toEqual({ x: 9, y: 12 })
    expect(editor.canUndo).toBe(true)
    expect(editor.undo()).toBe(true)
    expect(editor.map?.points[0]?.position).toEqual({ x: 5, y: 5 })
    expect(editor.canUndo).toBe(false)
    expect(editor.redo()).toBe(true)
    expect(editor.map?.points[0]?.position).toEqual({ x: 9, y: 12 })

    expect(editor.movePointTo('point-start', { x: 6, y: 6 })).toBe(true)
    expect(editor.canRedo).toBe(false)

    click(editor, { x: 6, y: 6 })
    expect(editor.updateDrag({ x: 7.3, y: 8.7 }, { shiftKey: true })).toBe(true)
    expect(editor.map?.points[0]?.position).toEqual({ x: 7.3, y: 8.7 })
    expect(editor.snapToGrid).toBe(true)
    expect(editor.obstacleClosedSetting).toBe(false)
    expect(editor.updateDrag({ x: 7.3, y: 8.7 })).toBe(true)
    expect(editor.map?.points[0]?.position).toEqual({ x: 7, y: 9 })
    editor.toolHandlers.onPointerUp?.(pointerEvent({ x: 7.3, y: 8.7 }))
  })

  it('не переносит точку в препятствие или за границу', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    click(editor, { x: 5, y: 5 })
    expect(editor.updateDrag({ x: 35, y: 30 })).toBe(false)
    expect(editor.updateDrag({ x: 0, y: 5 })).toBe(false)
    expect(editor.map?.points[0]?.position).toEqual({ x: 5, y: 5 })
    expect(editor.endDrag()).toBe(false)
    expect(editor.canUndo).toBe(false)
  })

  it('переносит объект целиком и отдельно вершину, отменяет жест Esc', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.setViewZoom(10)

    click(editor, { x: 35, y: 30 })
    expect(editor.selection).toEqual({
      kind: 'obstacle',
      obstacleId: 'wall-1',
      vertexIndex: null,
    })
    expect(editor.updateDrag({ x: 37.2, y: 32.4 })).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices).toEqual([
      { x: 32, y: 32 },
      { x: 42, y: 32 },
    ])
    editor.toolHandlers.onPointerUp?.(pointerEvent({ x: 37.2, y: 32.4 }))
    expect(editor.undo()).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices).toEqual([
      { x: 30, y: 30 },
      { x: 40, y: 30 },
    ])
    expect(editor.redo()).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices).toEqual([
      { x: 32, y: 32 },
      { x: 42, y: 32 },
    ])
    expect(editor.undo()).toBe(true)

    editor.setSnapToGrid(true)
    click(editor, { x: 30, y: 30 })
    expect(editor.selection).toEqual({
      kind: 'obstacle',
      obstacleId: 'wall-1',
      vertexIndex: 0,
    })
    expect(editor.updateDrag({ x: 28.6, y: 26.8 })).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices).toEqual([
      { x: 29, y: 27 },
      { x: 40, y: 30 },
    ])
    editor.toolHandlers.onPointerCancel?.(pointerEvent({ x: 28.6, y: 26.8 }))
    expect(editor.map?.obstacles[0]?.vertices).toEqual([
      { x: 30, y: 30 },
      { x: 40, y: 30 },
    ])
    expect(editor.canUndo).toBe(false)

    click(editor, { x: 35, y: 30 })
    expect(editor.updateDrag({ x: 36.5, y: 31.5 }, { shiftKey: true })).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices).toEqual([
      { x: 31.5, y: 31.5 },
      { x: 41.5, y: 31.5 },
    ])
    editor.toolHandlers.onPointerUp?.(pointerEvent({ x: 36.5, y: 31.5 }))
  })

  it('редактирует имена, параметры помещений и вершины с проверкой модели', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    expect(editor.updatePointName('point-start', '  Новый вход  ')).toBe(true)
    expect(editor.map?.points[0]?.name).toBe('Новый вход')
    expect(editor.updatePointName('point-start', '   ')).toBe(false)
    expect(editor.issue?.code).toBe('INVALID_POINT')

    expect(editor.updatePointRoom('point-start', { capacity: 300, throughput: 2.5 })).toBe(true)
    expect(editor.map?.points[0]?.room).toEqual({ capacity: 300, throughput: 2.5 })
    expect(editor.updatePointRoom('point-start', { throughput: 3 })).toBe(true)
    expect(editor.map?.points[0]?.room).toEqual({ capacity: 300, throughput: 3 })
    expect(editor.updatePointRoom('point-start', { capacity: 0 })).toBe(false)
    expect(editor.issue?.code).toBe('INVALID_POINT')
    expect(editor.map?.points[0]?.room.capacity).toBe(300)

    expect(editor.updateObstacleName('wall-1', '  Перегородка 2  ')).toBe(true)
    expect(editor.map?.obstacles[0]?.name).toBe('Перегородка 2')

    expect(editor.moveVertexTo('wall-1', 1, { x: 42.6, y: 30.2 })).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices[1]).toEqual({ x: 43, y: 30 })
    expect(editor.moveVertexTo('wall-1', 1, { x: 44.6, y: 30.2 }, { shiftKey: true })).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices[1]).toEqual({ x: 44.6, y: 30.2 })

    expect(editor.insertObstacleVertex('wall-1', 1, { x: 35, y: 30.4 })).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices).toHaveLength(3)
    expect(editor.deleteObstacleVertex('wall-1', 1)).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices).toHaveLength(2)
    expect(editor.deleteObstacleVertex('wall-1', 0)).toBe(false)

    expect(editor.moveObstacleBy('wall-1', { x: 10, y: 0 })).toBe(true)
    expect(editor.map?.obstacles[0]?.vertices[0]?.x).toBe(40)
  })

  it('удаляет выбранный объект, вершину и вершину по клавише Delete', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    editor.selectPoint('point-start')
    const prevent = vi.fn()
    expect(editor.handleKeyDown({ key: 'Delete', preventDefault: prevent })).toBe(true)
    expect(prevent).toHaveBeenCalled()
    expect(editor.map?.points.some((point) => point.id === 'point-start')).toBe(false)
    expect(editor.selection).toBeNull()

    editor.selectObstacle('obstacle-1')
    expect(editor.deleteSelected()).toBe(true)
    expect(editor.map?.obstacles.some((item) => item.id === 'obstacle-1')).toBe(false)

    editor.insertObstacleVertex('wall-1', 2, { x: 40, y: 40 })
    editor.moveObstacleBy('wall-1', { x: 0, y: 0 })
    editor.selectVertex('wall-1', 2)
    expect(editor.deleteSelected()).toBe(true)
    expect(editor.map?.obstacles.find((item) => item.id === 'wall-1')?.vertices).toHaveLength(2)
    expect(editor.selection).toEqual({
      kind: 'obstacle',
      obstacleId: 'wall-1',
      vertexIndex: null,
    })

    const input = { tagName: 'INPUT' } as unknown as EventTarget
    editor.selectPoint('point-room')
    expect(editor.handleKeyDown({ key: 'Delete', target: input })).toBe(false)
    expect(editor.map?.points.some((point) => point.id === 'point-room')).toBe(true)
  })

  it('показывает диагностику закрытой препятствием точки и восстановление после undo', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    expect(editor.validation?.valid).toBe(true)

    editor.moveObstacleBy('wall-1', { x: -25, y: -25 })
    expect(editor.map?.obstacles[0]?.vertices[0]).toEqual({ x: 5, y: 5 })
    expect(editor.validation?.valid).toBe(false)
    expect(editor.validation?.diagnostics.map((item) => item.code)).toContain('POINT_ON_WALL')

    editor.undo()
    expect(editor.validation?.valid).toBe(true)
  })

  it('редактирует имя и границы карты с историей и проверкой размеров', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    expect(
      editor.updateMapProperties({
        name: '  Новый этаж  ',
        bounds: { x: 0, y: 0, width: 120, height: 80 },
      }),
    ).toBe(true)
    expect(editor.map).toMatchObject({
      name: 'Новый этаж',
      bounds: { x: 0, y: 0, width: 120, height: 80 },
    })
    expect(editor.canUndo).toBe(true)

    expect(
      editor.updateMapProperties({ bounds: { x: 0, y: 0, width: 0, height: 80 } }),
    ).toBe(false)
    expect(editor.issue?.code).toBe('INVALID_MAP')
    expect(editor.map?.bounds.width).toBe(120)
    expect(editor.updateMapProperties({ name: '   ' })).toBe(false)
    expect(editor.map?.name).toBe('Новый этаж')

    expect(editor.undo()).toBe(true)
    expect(editor.map?.name).toBe('Этаж 1')
    expect(editor.map?.bounds).toEqual({ x: 0, y: 0, width: 100, height: 100 })
  })

  it('поддерживает Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y и отмену перетаскивания по Esc', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.updatePointName('point-start', 'Раз')
    editor.updatePointName('point-start', 'Два')

    expect(editor.handleKeyDown({ key: 'z', ctrlKey: true })).toBe(true)
    expect(editor.map?.points[0]?.name).toBe('Раз')
    expect(editor.handleKeyDown({ key: 'z', ctrlKey: true, shiftKey: true })).toBe(true)
    expect(editor.map?.points[0]?.name).toBe('Два')
    expect(editor.handleKeyDown({ key: 'z', ctrlKey: true })).toBe(true)
    expect(editor.handleKeyDown({ key: 'y', ctrlKey: true })).toBe(true)
    expect(editor.map?.points[0]?.name).toBe('Два')

    const input = { tagName: 'TEXTAREA' } as unknown as EventTarget
    expect(editor.handleKeyDown({ key: 'z', ctrlKey: true, target: input })).toBe(false)
    expect(editor.handleKeyDown({ key: 'z', ctrlKey: true, defaultPrevented: true })).toBe(false)

    click(editor, { x: 5, y: 5 })
    editor.updateDrag({ x: 8.4, y: 8.4 })
    expect(editor.map?.points[0]?.position).toEqual({ x: 8, y: 8 })
    const prevent = vi.fn()
    expect(
      editor.handleKeyDown({ key: 'Escape', preventDefault: prevent }),
    ).toBe(true)
    expect(prevent).toHaveBeenCalled()
    expect(editor.map?.points[0]?.position).toEqual({ x: 5, y: 5 })
    expect(editor.dragging).toBeNull()
    expect(editor.undo()).toBe(true)
    expect(editor.map?.points[0]?.name).toBe('Раз')
  })

  it('сбрасывает историю и временное состояние при открытии другой карты', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.updatePointName('point-start', 'Правка')
    expect(editor.canUndo).toBe(true)
    expect(editor.dirty).toBe(true)

    editor.startObstacleTool(true)
    editor.addObstacleVertex({ x: 10, y: 10 })
    expect(editor.mode).toBe('create-obstacle')

    harness.open(makeMap({ id: 'map-2' }))
    editor.observeStorageChange()
    expect(editor.map?.id).toBe('map-2')
    expect(editor.mode).toBe('select')
    expect(editor.obstacleDraft).toBeNull()
    expect(editor.selection).toBeNull()
    expect(editor.canUndo).toBe(false)
    expect(editor.canRedo).toBe(false)
    expect(editor.dirty).toBe(false)

    editor.updatePointName('point-start', 'На второй карте')
    expect(editor.canUndo).toBe(true)
    editor.undo()
    expect(editor.map?.id).toBe('map-2')
    expect(editor.map?.points[0]?.name).toBe('Вход')
    expect(editor.canUndo).toBe(false)

    const changedSameId = makeMap()
    changedSameId.name = 'Другая версия'
    harness.open(changedSameId)
    editor.observeStorageChange()
    expect(editor.canRedo).toBe(false)
    expect(editor.canUndo).toBe(false)
    expect(editor.map?.name).toBe('Другая версия')
  })
})


describe('перенос: финальная позиция, потеря захвата и изоляция истории', () => {
  it('учитывает финальную позицию и Shift на pointerup', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.setViewZoom(10)

    click(editor, { x: 5, y: 5 })
    expect(editor.updateDrag({ x: 7.4, y: 8.6 })).toBe(true)
    expect(editor.map?.points[0]?.position).toEqual({ x: 7, y: 9 })
    editor.toolHandlers.onPointerUp?.(
      pointerEvent({ x: 7.4, y: 8.6 }, { shiftKey: true }),
    )
    expect(editor.map?.points[0]?.position).toEqual({ x: 7.4, y: 8.6 })
    expect(editor.snapToGrid).toBe(true)
    expect(editor.dragging).toBeNull()
    expect(editor.canUndo).toBe(true)
    expect(editor.undo()).toBe(true)
    expect(editor.map?.points[0]?.position).toEqual({ x: 5, y: 5 })
  })

  it('простой клик по дробной точке не двигает её и не создаёт undo', () => {
    const map = makeMap()
    map.points[1]!.position = { x: 20.25, y: 20.375 }
    const harness = createHarness(map)
    const editor = createMapEditor(harness.binding)
    expect(editor.snapToGrid).toBe(true)

    click(editor, { x: 20.25, y: 20.375 })
    expect(editor.dragging?.target).toEqual({ kind: 'point', pointId: 'point-room' })
    editor.toolHandlers.onPointerUp?.(
      pointerEvent({ x: 20.25, y: 20.375 }),
    )

    expect(editor.selection).toEqual({ kind: 'point', pointId: 'point-room' })
    expect(editor.map?.points[1]?.position).toEqual({ x: 20.25, y: 20.375 })
    expect(editor.dragging).toBeNull()
    expect(editor.canUndo).toBe(false)
    expect(editor.dirty).toBe(false)
    expect(editor.snapToGrid).toBe(true)
  })

  it('применяет финальные координаты pointerup, если перенос сдвинулся без move', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    click(editor, { x: 5, y: 5 })
    editor.toolHandlers.onPointerUp?.(
      pointerEvent({ x: 7.4, y: 8.6 }),
    )
    expect(editor.map?.points[0]?.position).toEqual({ x: 7, y: 9 })
    expect(editor.dragging).toBeNull()
    expect(editor.canUndo).toBe(true)
    expect(editor.undo()).toBe(true)
    expect(editor.map?.points[0]?.position).toEqual({ x: 5, y: 5 })
  })

  it('завершает перенос при hover без нажатой кнопки и не двигает объект', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    click(editor, { x: 20, y: 20 })
    expect(editor.updateDrag({ x: 24, y: 23 })).toBe(true)
    editor.toolHandlers.onPointerMove?.(
      pointerEvent({ x: 27, y: 24 }, { buttons: 0 }),
    )
    expect(editor.dragging).toBeNull()
    expect(editor.map?.points.find((point) => point.id === 'point-room')?.position).toEqual({
      x: 24,
      y: 23,
    })
    expect(editor.canUndo).toBe(true)
  })

  it('отменяет перенос при blur, потере захвата и pointercancel без залипания', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)

    click(editor, { x: 20, y: 20 })
    expect(editor.updateDrag({ x: 24, y: 23 })).toBe(true)
    window.dispatchEvent(new Event('blur'))
    expect(editor.dragging).toBeNull()
    expect(editor.map?.points.find((point) => point.id === 'point-room')?.position).toEqual({
      x: 20,
      y: 20,
    })
    expect(editor.canUndo).toBe(false)

    const element = document.createElement('div')
    const setPointerCapture = vi.fn()
    const releasePointerCapture = vi.fn()
    Object.assign(element, {
      setPointerCapture,
      hasPointerCapture: () => true,
      releasePointerCapture,
    })
    const down = pointerEvent(
      { x: 20, y: 20 },
      { currentTarget: element, pointerId: 7 },
    )
    editor.toolHandlers.onPointerDown?.(down)
    expect(setPointerCapture).toHaveBeenCalledWith(7)
    expect(editor.updateDrag({ x: 24, y: 23 })).toBe(true)
    const lost = new Event('lostpointercapture')
    Object.defineProperty(lost, 'pointerId', { value: 7 })
    element.dispatchEvent(lost)
    expect(editor.dragging).toBeNull()
    expect(editor.map?.points.find((point) => point.id === 'point-room')?.position).toEqual({
      x: 20,
      y: 20,
    })
    expect(releasePointerCapture).toHaveBeenCalledWith(7)
    expect(editor.canUndo).toBe(false)

    click(editor, { x: 20, y: 20 })
    expect(editor.updateDrag({ x: 24, y: 23 })).toBe(true)
    editor.toolHandlers.onPointerCancel?.(pointerEvent({ x: 24, y: 23 }, { pointerId: 1 }))
    expect(editor.dragging).toBeNull()
    expect(editor.map?.points.find((point) => point.id === 'point-room')?.position).toEqual({
      x: 20,
      y: 20,
    })
  })

  it('dispose отменяет перенос, снимает захват и подписки, blur больше не меняет карту', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    const element = document.createElement('div')
    const setPointerCapture = vi.fn()
    const releasePointerCapture = vi.fn()
    Object.assign(element, {
      setPointerCapture,
      hasPointerCapture: () => true,
      releasePointerCapture,
    })
    const removeWindowListener = vi.spyOn(window, 'removeEventListener')
    try {
      editor.toolHandlers.onPointerDown?.(
        pointerEvent({ x: 20, y: 20 }, { currentTarget: element, pointerId: 9 }),
      )
      expect(editor.updateDrag({ x: 24, y: 23 })).toBe(true)
      expect(editor.map?.points[1]?.position).toEqual({ x: 24, y: 23 })

      editor.dispose()
      expect(editor.dragging).toBeNull()
      expect(editor.map?.points[1]?.position).toEqual({ x: 20, y: 20 })
      expect(editor.canUndo).toBe(false)
      expect(releasePointerCapture).toHaveBeenCalledWith(9)
      expect(removeWindowListener).toHaveBeenCalledWith('blur', expect.any(Function))
      expect(removeWindowListener).toHaveBeenCalledWith('pointerup', expect.any(Function))
      expect(removeWindowListener).toHaveBeenCalledWith('pointercancel', expect.any(Function))

      window.dispatchEvent(new Event('blur'))
      expect(editor.map?.points[1]?.position).toEqual({ x: 20, y: 20 })
      expect(editor.canUndo).toBe(false)
    } finally {
      removeWindowListener.mockRestore()
    }
  })

  it('блокировка ввода игнорирует нативный dblclick, указатель и клавиатуру', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    const target = document.createElement('div')

    editor.startObstacleTool(false)
    click(editor, { x: 10, y: 10 }, { currentTarget: target })
    click(editor, { x: 20, y: 10 }, { currentTarget: target })
    expect(editor.obstacleDraft?.vertices).toHaveLength(2)

    editor.setInteractionLocked(true)
    expect(editor.interactionLockedState).toBe(true)
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(editor.mode).toBe('create-obstacle')
    expect(editor.obstacleDraft?.vertices).toHaveLength(2)
    expect(editor.handleDoubleClick()).toBe(false)

    click(editor, { x: 30, y: 30 }, { currentTarget: target })
    expect(editor.obstacleDraft?.vertices).toHaveLength(2)
    expect(editor.handleKeyDown({ key: 'Escape' })).toBe(false)
    expect(editor.mode).toBe('create-obstacle')

    editor.setInteractionLocked(false)
    expect(editor.interactionLockedState).toBe(false)
    expect(editor.handleKeyDown({ key: 'Enter' })).toBe(true)
    expect(editor.mode).toBe('select')
    expect(editor.map?.obstacles).toHaveLength(3)
  })

  it('dispose снимает подписку dblclick с контейнера черновика', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    const target = document.createElement('div')
    const removeListener = vi.spyOn(target, 'removeEventListener')

    editor.startObstacleTool(false)
    click(editor, { x: 10, y: 10 }, { currentTarget: target })
    click(editor, { x: 20, y: 10 }, { currentTarget: target })
    editor.dispose()

    expect(removeListener).toHaveBeenCalledWith('dblclick', expect.any(Function))
    expect(editor.mode).toBe('select')
    expect(editor.obstacleDraft).toBeNull()

    editor.startObstacleTool(false)
    editor.addObstacleVertex({ x: 10, y: 10 })
    editor.addObstacleVertex({ x: 20, y: 10 })
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(editor.mode).toBe('create-obstacle')
    expect(editor.obstacleDraft?.vertices).toHaveLength(2)
  })

  it('не удаляет объект и не ломает историю Delete/undo в середине переноса', () => {
    const harness = createHarness(makeMap())
    const editor = createMapEditor(harness.binding)
    editor.setViewZoom(10)

    click(editor, { x: 20, y: 20 })
    expect(editor.updateDrag({ x: 24, y: 23 })).toBe(true)
    const preventDelete = vi.fn()
    expect(
      editor.handleKeyDown({ key: 'Delete', preventDefault: preventDelete }),
    ).toBe(false)
    expect(preventDelete).not.toHaveBeenCalled()
    expect(editor.map?.points.some((point) => point.id === 'point-room')).toBe(true)

    const preventUndo = vi.fn()
    expect(
      editor.handleKeyDown({ key: 'z', ctrlKey: true, preventDefault: preventUndo }),
    ).toBe(false)
    expect(editor.map?.points.find((point) => point.id === 'point-room')?.position).toEqual({
      x: 24,
      y: 23,
    })

    expect(editor.updateDrag({ x: 26, y: 22 })).toBe(true)
    editor.toolHandlers.onPointerUp?.(pointerEvent({ x: 26, y: 22 }))
    expect(editor.map?.points.find((point) => point.id === 'point-room')?.position).toEqual({
      x: 26,
      y: 22,
    })

    expect(editor.undo()).toBe(true)
    expect(editor.map?.points.find((point) => point.id === 'point-room')?.position).toEqual({
      x: 20,
      y: 20,
    })
    expect(editor.canUndo).toBe(false)
    expect(editor.redo()).toBe(true)
    expect(editor.map?.points.find((point) => point.id === 'point-room')?.position).toEqual({
      x: 26,
      y: 22,
    })
  })
})
