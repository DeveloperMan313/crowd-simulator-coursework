import type { Vec2 } from '@/models/common'
import { NameSchema } from '@/models/common'
import {
  DEFAULT_ROOM_CAPACITY,
  DEFAULT_ROOM_THROUGHPUT,
  MapPointSchema,
  MapSchema,
  ObstacleSchema,
  type MapEntity,
  type MapPoint,
} from '@/models/map'
import { checkPointPlacement, isFinitePoint, type PositionBlockReason } from '@/engine/geometry'
import type {
  CanvasPointerEvent,
  CanvasToolHandlers,
} from '@/renderer/camera-controller'
import { validateMapForEditing } from './diagnostics'
import {
  hitToleranceMeters,
  normalizeGridStep,
  shouldSnapToGrid,
  snapPointToGrid,
} from './grid'
import { hitTestMap } from './hit-test'
import { measureSelection, type ObstacleMeasurement } from './measurement'
import {
  DEFAULT_GRID_STEP_METERS,
  DEFAULT_HIT_TOLERANCE_PIXELS,
  type MapEditorDragState,
  type MapEditorDragTarget,
  type MapEditorHit,
  type MapEditorIssue,
  type MapEditorKeyEvent,
  type MapEditorMode,
  type MapEditorOptions,
  type MapEditorSelection,
  type MapValidationReport,
  type ObstacleDraft,
  type PlacePointResult,
  type PointTool,
} from './types'

export interface MapEditorBinding {
  /** Текущая карта хранится в Zustand; редактор не держит её постоянную копию. */
  getMap(): MapEntity | null
  setMap(map: MapEntity): void
  isDirty?(): boolean
  /**
   * Поколение слота: меняется при явном открытии, сбросе или закрытии.
   * Позволяет отличить повторное открытие тех же данных от сохранения в том же слоте.
   */
  getGeneration?(): number | undefined
}

type PointerCaptureElement = EventTarget & {
  setPointerCapture?: (pointerId: number) => void
  hasPointerCapture?: (pointerId: number) => boolean
  releasePointerCapture?: (pointerId: number) => void
}

export interface MapEditorSnapshot {
  map: MapEntity | null
  dirty: boolean
  hasUnsavedChanges: boolean
  mode: MapEditorMode
  obstacleDraft: ObstacleDraft | null
  pointTool: PointTool | null
  selection: MapEditorSelection | null
  snapToGrid: boolean
  gridStepMeters: number
  obstacleClosedSetting: boolean
  viewZoom: number
  dragging: MapEditorDragState | null
  canUndo: boolean
  canRedo: boolean
  validation: MapValidationReport | null
  issue: MapEditorIssue | null
  selectionMeasurement: ObstacleMeasurement | null
}

interface DragSession {
  target: MapEditorDragTarget
  pointerId: number | null
  grabOffset: Vec2
  pointerStartWorld: Vec2
  moved: boolean
  /** Временный снимок только для группировки перетаскивания и отмены. */
  startMap: MapEntity
}

let fallbackIdCounter = 0

function defaultGenerateId(prefix: string, existingIds: ReadonlySet<string>): string {
  const makeSuffix = (): string => {
    const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
      return cryptoApi.randomUUID()
    }
    fallbackIdCounter += 1
    return `${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}`
  }
  let candidate = `${prefix}-${makeSuffix()}`
  while (existingIds.has(candidate)) {
    candidate = `${prefix}-${makeSuffix()}`
  }
  return candidate
}

function cloneMap(map: MapEntity): MapEntity {
  return structuredClone(map)
}

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      result[key] = canonicalizeJson(record[key])
    }
    return result
  }
  return value
}

/** Сравнение содержимого карты без зависимости от порядка ключей. */
function mapsEqual(a: MapEntity, b: MapEntity): boolean {
  if (a === b) return true
  return JSON.stringify(canonicalizeJson(a)) === JSON.stringify(canonicalizeJson(b))
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false
  const element = target as { tagName?: string; isContentEditable?: boolean }
  if (element.isContentEditable) return true
  const tagName = element.tagName
  return tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT'
}

function placementMessage(reason: PositionBlockReason): string {
  switch (reason) {
    case 'OUTSIDE_BOUNDS':
      return 'Точка находится вне границ карты'
    case 'MAP_BOUNDARY':
      return 'Точка не может находиться на границе карты'
    case 'WALL':
      return 'Точка не может лежать на стене'
    case 'OBSTACLE':
      return 'Точка не может находиться внутри или на границе препятствия'
    case 'INVALID_POSITION':
      return 'Координаты точки должны быть конечными'
    default:
      return 'Точка не может быть размещена в выбранном месте'
  }
}

function samePoint(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y
}

/**
 * Логика редактора карт без UI и рендерера.
 * Текущая карта читается и записывается через привязку к Zustand;
 * внутри хранятся только черновики, выбор, временное состояние жеста
 * и история undo/redo.
 */
export class MapEditorController {
  private readonly binding: MapEditorBinding
  private readonly hitTolerancePixels: number
  private readonly generateId: (prefix: string, existingIds: ReadonlySet<string>) => string
  private readonly listeners = new Set<() => void>()

  private pastMaps: MapEntity[] = []
  private futureMaps: MapEntity[] = []

  private currentMode: MapEditorMode = 'select'
  private currentObstacleDraft: ObstacleDraft | null = null
  private currentPointTool: PointTool | null = null
  private currentSelection: MapEditorSelection | null = null
  private snapToGridEnabled: boolean
  private gridStep: number
  private closedSetting: boolean
  private currentViewZoom: number
  private currentDrag: DragSession | null = null
  private currentIssue: MapEditorIssue | null = null
  private interactionLocked = false

  private obstacleDoubleClickTarget: EventTarget | null = null
  private lastObstaclePointerVertexCount: number | null = null
  private dragCaptureElement: PointerCaptureElement | null = null
  private dragCapturePointerId: number | null = null
  private dragWindowListenersAttached = false

  private lastObservedMap: MapEntity | null = null
  private lastObservedGeneration: number | undefined
  private lastWrittenMap: MapEntity | null = null
  private cachedValidationMap: MapEntity | null = null
  private cachedValidation: MapValidationReport | null = null

  readonly toolHandlers: CanvasToolHandlers

  private readonly handleNativeDoubleClick = (event: Event): void => {
    if (this.interactionLocked) return
    if ((event as MouseEvent).defaultPrevented) return
    if (this.currentMode !== 'create-obstacle') return
    if (this.handleDoubleClick()) event.preventDefault?.()
  }

  private readonly handleDragWindowBlur = (): void => {
    if (this.currentDrag) this.cancelDrag()
  }

  private readonly handleDragVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (this.currentDrag) this.cancelDrag()
    }
  }

  private readonly handleDragWindowPointerUp = (event: PointerEvent): void => {
    const drag = this.currentDrag
    if (!drag) return
    if (drag.pointerId !== null && drag.pointerId !== event.pointerId) return
    if (event.button !== 0) return
    this.endDrag()
  }

  private readonly handleDragWindowPointerCancel = (event: PointerEvent): void => {
    const drag = this.currentDrag
    if (!drag) return
    if (drag.pointerId !== null && drag.pointerId !== event.pointerId) return
    this.cancelDrag()
  }

  private readonly handleDragLostPointerCapture = (event: Event): void => {
    const drag = this.currentDrag
    if (!drag) return
    const pointerId = (event as PointerEvent).pointerId
    if (
      typeof pointerId === 'number' &&
      this.dragCapturePointerId !== null &&
      pointerId !== this.dragCapturePointerId
    ) {
      return
    }
    this.cancelDrag()
  }

  constructor(binding: MapEditorBinding, options: MapEditorOptions = {}) {
    this.binding = binding
    this.snapToGridEnabled = options.snapToGrid ?? true
    this.gridStep = normalizeGridStep(options.gridStepMeters ?? DEFAULT_GRID_STEP_METERS)
    this.hitTolerancePixels = options.hitTolerancePixels ?? DEFAULT_HIT_TOLERANCE_PIXELS
    this.currentViewZoom = Number.isFinite(options.viewZoom) && (options.viewZoom ?? 0) > 0
      ? options.viewZoom!
      : 1
    this.closedSetting = options.obstacleClosedSetting ?? false
    this.generateId = options.generateId ?? defaultGenerateId

    const initialMap = this.binding.getMap()
    this.lastObservedMap = initialMap
    this.lastWrittenMap = initialMap
    this.lastObservedGeneration = this.binding.getGeneration?.()

    this.toolHandlers = {
      onPointerDown: (event) => this.handlePointerDown(event),
      onPointerMove: (event) => this.handlePointerMove(event),
      onPointerUp: (event) => this.handlePointerUp(event),
      onPointerCancel: (event) => this.handlePointerCancel(event),
    }
  }

  get map(): MapEntity | null {
    this.synchronize()
    return this.binding.getMap()
  }

  get dirty(): boolean {
    this.synchronize()
    return this.binding.isDirty?.() ?? false
  }

  get hasUnsavedChanges(): boolean {
    return this.dirty
  }

  get mode(): MapEditorMode {
    this.synchronize()
    return this.currentMode
  }

  get obstacleDraft(): ObstacleDraft | null {
    this.synchronize()
    if (!this.currentObstacleDraft) return null
    return {
      closed: this.currentObstacleDraft.closed,
      vertices: this.currentObstacleDraft.vertices.map((vertex) => ({ ...vertex })),
    }
  }

  get pointTool(): PointTool | null {
    this.synchronize()
    return this.currentPointTool ? { ...this.currentPointTool } : null
  }

  get selection(): MapEditorSelection | null {
    this.synchronize()
    return this.currentSelection ? cloneSelection(this.currentSelection) : null
  }

  get snapToGrid(): boolean {
    return this.snapToGridEnabled
  }

  get gridStepMeters(): number {
    return this.gridStep
  }

  get obstacleClosedSetting(): boolean {
    return this.closedSetting
  }

  get viewZoom(): number {
    return this.currentViewZoom
  }

  get dragging(): MapEditorDragState | null {
    this.synchronize()
    if (!this.currentDrag) return null
    return {
      target: { ...this.currentDrag.target },
      pointerId: this.currentDrag.pointerId,
    }
  }

  get canUndo(): boolean {
    this.synchronize()
    return this.historyAvailable() && this.pastMaps.length > 0
  }

  get canRedo(): boolean {
    this.synchronize()
    return this.historyAvailable() && this.futureMaps.length > 0
  }

  get validation(): MapValidationReport | null {
    const map = this.map
    if (!map) return null
    if (this.cachedValidationMap === map && this.cachedValidation) {
      return this.cachedValidation
    }
    const report = validateMapForEditing(map)
    this.cachedValidationMap = map
    this.cachedValidation = report
    return report
  }

  get selectionMeasurement(): ObstacleMeasurement | null {
    return measureSelection(this.map, this.currentSelection)
  }

  get issue(): MapEditorIssue | null {
    this.synchronize()
    return this.currentIssue ? { ...this.currentIssue } : null
  }

  get interactionLockedState(): boolean {
    return this.interactionLocked
  }

  getState(): MapEditorSnapshot {
    this.synchronize()
    return {
      map: this.map,
      dirty: this.dirty,
      hasUnsavedChanges: this.hasUnsavedChanges,
      mode: this.mode,
      obstacleDraft: this.obstacleDraft,
      pointTool: this.pointTool,
      selection: this.selection,
      snapToGrid: this.snapToGrid,
      gridStepMeters: this.gridStep,
      obstacleClosedSetting: this.obstacleClosedSetting,
      viewZoom: this.viewZoom,
      dragging: this.dragging,
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      validation: this.validation,
      issue: this.issue,
      selectionMeasurement: this.selectionMeasurement,
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Синхронно снимает временные DOM-подписки и захваты, отменяет активный
   * перенос и освобождает подписчиков. Безопасно вызывать из cleanup эффекта
   * React, в том числе при StrictMode: контроллер остаётся пригодным для
   * повторной подписки после условного remount.
   */
  dispose = (): void => {
    this.synchronize()
    const drag = this.currentDrag
    if (drag) {
      const current = this.binding.getMap()
      if (current !== null && !mapsEqual(drag.startMap, current)) {
        this.writeMap(cloneMap(drag.startMap))
      }
      this.currentDrag = null
      this.pruneSelection(this.binding.getMap())
    } else {
      this.currentDrag = null
    }
    this.detachDragDom()
    this.detachObstacleDoubleClickListener()
    this.lastObstaclePointerVertexCount = null
    this.currentMode = 'select'
    this.currentObstacleDraft = null
    this.currentPointTool = null
    this.currentIssue = null
    this.listeners.clear()
  }

  observeStorageChange = (): void => {
    if (this.synchronize()) this.notify()
  }

  setSnapToGrid = (enabled: boolean): void => {
    if (this.snapToGridEnabled === enabled) return
    this.snapToGridEnabled = enabled
    this.notify()
  }

  setGridStep = (stepMeters: number): boolean => {
    if (!Number.isFinite(stepMeters) || stepMeters <= 0) {
      this.setIssue('INVALID_GRID_STEP', 'Шаг сетки должен быть положительным конечным числом')
      return false
    }
    if (this.gridStep !== stepMeters) {
      this.gridStep = stepMeters
      this.notify()
    }
    return true
  }

  setViewZoom = (zoom: number): void => {
    if (!Number.isFinite(zoom) || zoom <= 0) return
    if (this.currentViewZoom === zoom) return
    this.currentViewZoom = zoom
    this.notify()
  }

  setObstacleClosedSetting = (closed: boolean): void => {
    if (this.closedSetting === closed) return
    this.closedSetting = closed
    this.notify()
  }

  clearIssue = (): void => {
    if (!this.currentIssue) return
    this.currentIssue = null
    this.notify()
  }

  /**
   * Блокирует ввод с указателя, клавиатуры и нативные жесты (включая
   * собственный обработчик dblclick) на время асинхронных операций или
   * модальных диалогов. Прямые команды редактирования остаются доступны
   * программным адаптерам.
   */
  setInteractionLocked = (locked: boolean): void => {
    this.synchronize()
    if (this.interactionLocked === locked) return
    this.interactionLocked = locked
    this.notify()
  }

  startObstacleTool = (closed?: boolean): void => {
    this.synchronize()
    if (this.currentDrag) this.cancelDrag()
    const value = closed ?? this.closedSetting
    this.closedSetting = value
    this.detachObstacleDoubleClickListener()
    this.lastObstaclePointerVertexCount = null
    this.currentMode = 'create-obstacle'
    this.currentObstacleDraft = { closed: value, vertices: [] }
    this.currentPointTool = null
    this.currentSelection = null
    this.currentIssue = null
    this.notify()
  }

  addObstacleVertex = (
    world: Vec2,
    options: { shiftKey?: boolean } = {},
  ): boolean => {
    this.synchronize()
    if (this.currentMode !== 'create-obstacle' || !this.currentObstacleDraft) {
      return false
    }
    if (!isFinitePoint(world)) {
      this.setIssue('INVALID_POSITION', 'Координаты вершины должны быть конечными')
      return false
    }
    const target = this.applySnapping(world, options.shiftKey ?? false, this.map?.bounds)
    this.lastObstaclePointerVertexCount = null
    this.currentObstacleDraft = {
      ...this.currentObstacleDraft,
      vertices: [
        ...this.currentObstacleDraft.vertices,
        { x: target.x, y: target.y },
      ],
    }
    this.clearIssueSilently()
    this.notify()
    return true
  }

  removeLastObstacleVertexOrCancel = (): 'removed' | 'cancelled' | 'none' => {
    this.synchronize()
    if (this.currentMode !== 'create-obstacle' || !this.currentObstacleDraft) {
      return 'none'
    }
    this.lastObstaclePointerVertexCount = null
    if (this.currentObstacleDraft.vertices.length === 0) {
      this.cancelObstacleDraft()
      return 'cancelled'
    }
    this.currentObstacleDraft = {
      ...this.currentObstacleDraft,
      vertices: this.currentObstacleDraft.vertices.slice(0, -1),
    }
    this.clearIssueSilently()
    this.notify()
    return 'removed'
  }

  /**
   * Завершает черновик по реальному браузерному событию dblclick.
   * Второй pointerdown двойного щелчка уже добавил вершину, поэтому
   * совпадающие хвостовые вершины схлопываются до одной.
   */
  handleDoubleClick = (): boolean => {
    this.synchronize()
    if (this.interactionLocked) return false
    const draft = this.currentObstacleDraft
    if (this.currentMode !== 'create-obstacle' || !draft) return false
    let vertices = draft.vertices
    const pointerVertexCount = this.lastObstaclePointerVertexCount
    this.lastObstaclePointerVertexCount = null
    if (
      pointerVertexCount !== null &&
      vertices.length === pointerVertexCount
    ) {
      // Второй клик двойного щелчка добавляет вершину даже при смещении
      // на несколько пикселей; убираем именно его вклад до проверки минимума,
      // сохраняя первую вершину двойного клика и оставляя рисование активным.
      vertices = vertices.slice(0, -1)
    } else {
      while (vertices.length >= 2) {
        const last = vertices[vertices.length - 1]!
        const previous = vertices[vertices.length - 2]!
        if (!samePoint(last, previous)) break
        vertices = vertices.slice(0, -1)
      }
    }
    if (vertices.length !== draft.vertices.length) {
      this.currentObstacleDraft = { ...draft, vertices }
    }
    return this.finishObstacleDraft()
  }

  finishObstacleDraft = (): boolean => {
    this.synchronize()
    const draft = this.currentObstacleDraft
    if (this.currentMode !== 'create-obstacle' || !draft) return false
    const minimum = draft.closed ? 3 : 2
    if (draft.vertices.length < minimum) {
      this.setIssue(
        'INVALID_OBSTACLE',
        draft.closed
          ? 'Замкнутое препятствие должно содержать не менее трёх вершин'
          : 'Открытая стена должна содержать не менее двух вершин',
      )
      return false
    }
    const map = this.map
    if (!map) {
      this.setIssue('NO_MAP', 'Карта не открыта')
      return false
    }
    const id = this.generateId(
      'obstacle',
      new Set(map.obstacles.map((obstacle) => obstacle.id)),
    )
    const parsed = ObstacleSchema.safeParse({
      id,
      name: '',
      closed: draft.closed,
      vertices: draft.vertices.map((vertex) => ({ ...vertex })),
    })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_OBSTACLE',
        parsed.error.issues[0]?.message ?? 'Некорректное препятствие',
      )
      return false
    }
    const next: MapEntity = { ...map, obstacles: [...map.obstacles, parsed.data] }
    this.currentMode = 'select'
    this.currentObstacleDraft = null
    this.currentPointTool = null
    this.currentSelection = { kind: 'obstacle', obstacleId: id, vertexIndex: null }
    this.detachObstacleDoubleClickListener()
    this.lastObstaclePointerVertexCount = null
    this.commitMapChange(next)
    return true
  }

  cancelObstacleDraft = (): boolean => {
    this.synchronize()
    if (this.currentMode !== 'create-obstacle' && !this.currentObstacleDraft) {
      return false
    }
    this.currentMode = 'select'
    this.currentObstacleDraft = null
    this.currentPointTool = null
    this.detachObstacleDoubleClickListener()
    this.lastObstaclePointerVertexCount = null
    this.clearIssueSilently()
    this.notify()
    return true
  }

  startPointTool = (name: string): boolean => {
    this.synchronize()
    const parsed = NameSchema.safeParse(name)
    if (!parsed.success) {
      this.setIssue(
        'INVALID_NAME',
        parsed.error.issues[0]?.message ?? 'Имя точки не может быть пустым',
      )
      return false
    }
    if (this.currentDrag) this.cancelDrag()
    this.currentMode = 'create-point'
    this.currentPointTool = { name: parsed.data }
    this.currentObstacleDraft = null
    this.currentSelection = null
    this.detachObstacleDoubleClickListener()
    this.clearIssueSilently()
    this.notify()
    return true
  }

  placePoint = (
    world: Vec2,
    options: { shiftKey?: boolean } = {},
  ): PlacePointResult => {
    this.synchronize()
    if (this.currentMode !== 'create-point' || !this.currentPointTool) {
      return {
        ok: false,
        reason: 'NO_ACTIVE_POINT_TOOL',
        message: 'Инструмент точки не активен',
      }
    }
    const map = this.map
    if (!map) {
      return { ok: false, reason: 'NO_MAP', message: 'Карта не открыта' }
    }
    if (!isFinitePoint(world)) {
      const message = placementMessage('INVALID_POSITION')
      this.setIssue('INVALID_POSITION', message)
      return { ok: false, reason: 'INVALID_POSITION', message }
    }
    const target = this.applySnapping(world, options.shiftKey ?? false, map.bounds)
    const placement = checkPointPlacement(map, target)
    if (!placement.allowed) {
      const reason = placement.reason ?? 'INVALID_POSITION'
      const message = placementMessage(reason)
      this.setIssue(reason, message)
      return { ok: false, reason, message, obstacleId: placement.obstacleId }
    }
    const id = this.generateId('point', new Set(map.points.map((point) => point.id)))
    const parsed = MapPointSchema.safeParse({
      id,
      name: this.currentPointTool.name,
      position: target,
      room: { capacity: DEFAULT_ROOM_CAPACITY, throughput: DEFAULT_ROOM_THROUGHPUT },
    })
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? 'Некорректная точка'
      this.setIssue('INVALID_NAME', message)
      return { ok: false, reason: 'INVALID_NAME', message }
    }
    const point = parsed.data
    const next: MapEntity = { ...map, points: [...map.points, point] }
    this.currentMode = 'select'
    this.currentPointTool = null
    this.currentSelection = { kind: 'point', pointId: id }
    this.detachObstacleDoubleClickListener()
    this.commitMapChange(next)
    return { ok: true, point }
  }

  cancelPointTool = (): boolean => {
    this.synchronize()
    if (this.currentMode !== 'create-point' && !this.currentPointTool) return false
    this.currentMode = 'select'
    this.currentPointTool = null
    this.currentIssue = null
    this.notify()
    return true
  }

  selectPoint = (pointId: string): boolean => {
    this.synchronize()
    const map = this.map
    if (!map?.points.some((point) => point.id === pointId)) return false
    this.currentSelection = { kind: 'point', pointId }
    this.clearIssueSilently()
    this.notify()
    return true
  }

  selectObstacle = (obstacleId: string, vertexIndex: number | null = null): boolean => {
    this.synchronize()
    const map = this.map
    const obstacle = map?.obstacles.find((item) => item.id === obstacleId)
    if (!obstacle) return false
    if (vertexIndex !== null) {
      if (
        !Number.isInteger(vertexIndex) ||
        vertexIndex < 0 ||
        vertexIndex >= obstacle.vertices.length
      ) {
        return false
      }
    }
    this.currentSelection = { kind: 'obstacle', obstacleId, vertexIndex }
    this.clearIssueSilently()
    this.notify()
    return true
  }

  selectVertex = (obstacleId: string, vertexIndex: number): boolean => {
    return this.selectObstacle(obstacleId, vertexIndex)
  }

  clearSelection = (): boolean => {
    this.synchronize()
    if (!this.currentSelection) return false
    this.currentSelection = null
    this.notify()
    return true
  }

  hitTest = (world: Vec2, toleranceMeters?: number): MapEditorHit | null => {
    const map = this.map
    if (!map) return null
    const tolerance =
      toleranceMeters ??
      hitToleranceMeters(this.currentViewZoom, this.hitTolerancePixels)
    return hitTestMap(map, world, tolerance)
  }

  selectAt = (world: Vec2, options: { toleranceMeters?: number } = {}): MapEditorSelection | null => {
    this.synchronize()
    const hit = this.hitTest(world, options.toleranceMeters)
    if (!hit) {
      if (this.currentSelection) {
        this.currentSelection = null
        this.notify()
      }
      return null
    }
    const selection = selectionFromHit(hit)
    this.currentSelection = selection
    this.clearIssueSilently()
    this.notify()
    return cloneSelection(selection)
  }

  beginDrag = (
    target: MapEditorDragTarget,
    pointerWorld: Vec2,
    options: { pointerId?: number | null } = {},
  ): boolean => {
    this.synchronize()
    if (this.currentMode !== 'select' || this.currentDrag) return false
    const map = this.map
    if (!map || !isFinitePoint(pointerWorld)) return false

    let anchor: Vec2
    let selection: MapEditorSelection
    if (target.kind === 'point') {
      const point = map.points.find((item) => item.id === target.pointId)
      if (!point || !isFinitePoint(point.position)) return false
      anchor = point.position
      selection = { kind: 'point', pointId: target.pointId }
    } else if (target.kind === 'obstacle') {
      const obstacle = map.obstacles.find((item) => item.id === target.obstacleId)
      if (!obstacle || obstacle.vertices.length === 0) return false
      anchor = obstacle.vertices[0]!
      if (!isFinitePoint(anchor)) return false
      selection = { kind: 'obstacle', obstacleId: target.obstacleId, vertexIndex: null }
    } else {
      const obstacle = map.obstacles.find((item) => item.id === target.obstacleId)
      const vertex = obstacle?.vertices[target.vertexIndex]
      if (!obstacle || !vertex || !isFinitePoint(vertex)) return false
      if (
        !Number.isInteger(target.vertexIndex) ||
        target.vertexIndex < 0 ||
        target.vertexIndex >= obstacle.vertices.length
      ) {
        return false
      }
      anchor = vertex
      selection = {
        kind: 'obstacle',
        obstacleId: target.obstacleId,
        vertexIndex: target.vertexIndex,
      }
    }

    this.currentDrag = {
      target: { ...target },
      pointerId: options.pointerId ?? null,
      grabOffset: { x: anchor.x - pointerWorld.x, y: anchor.y - pointerWorld.y },
      pointerStartWorld: { x: pointerWorld.x, y: pointerWorld.y },
      moved: false,
      startMap: cloneMap(map),
    }
    this.currentSelection = selection
    this.currentIssue = null
    this.attachDragWindowListeners()
    this.notify()
    return true
  }

  updateDrag = (
    pointerWorld: Vec2,
    options: { shiftKey?: boolean } = {},
  ): boolean => {
    this.synchronize()
    const drag = this.currentDrag
    if (!drag || !isFinitePoint(pointerWorld)) return false
    const current = this.binding.getMap()
    if (!current) return false
    drag.moved = true

    const rawTarget = {
      x: pointerWorld.x + drag.grabOffset.x,
      y: pointerWorld.y + drag.grabOffset.y,
    }
    const snappedTarget = this.applySnapping(
      rawTarget,
      options.shiftKey ?? false,
      drag.startMap.bounds,
    )
    const dragTarget = drag.target

    if (dragTarget.kind === 'point') {
      const original = drag.startMap.points.find((point) => point.id === dragTarget.pointId)
      if (!original) return false
      if (!isFinitePoint(snappedTarget)) return false
      if (!checkPointPlacement(drag.startMap, snappedTarget).allowed) return false
      const currentPoint = current.points.find((point) => point.id === dragTarget.pointId)
      if (currentPoint && samePoint(currentPoint.position, snappedTarget)) return false
      const next: MapEntity = {
        ...drag.startMap,
        points: drag.startMap.points.map((point) =>
          point.id === dragTarget.pointId
            ? { ...point, position: { x: snappedTarget.x, y: snappedTarget.y } }
            : point,
        ),
      }
      this.writeMap(next)
      this.notify()
      return true
    }

    if (dragTarget.kind === 'vertex') {
      const originalObstacle = drag.startMap.obstacles.find(
        (obstacle) => obstacle.id === dragTarget.obstacleId,
      )
      const index = dragTarget.vertexIndex
      if (!originalObstacle || index < 0 || index >= originalObstacle.vertices.length) {
        return false
      }
      if (!isFinitePoint(snappedTarget)) return false
      const vertices = originalObstacle.vertices.map((vertex, vertexIndex) =>
        vertexIndex === index ? { x: snappedTarget.x, y: snappedTarget.y } : { ...vertex },
      )
      const currentObstacle = current.obstacles.find(
        (obstacle) => obstacle.id === dragTarget.obstacleId,
      )
      const currentVertex = currentObstacle?.vertices[index]
      if (currentVertex && samePoint(currentVertex, snappedTarget)) return false
      const nextObstacle = { ...originalObstacle, vertices }
      const next: MapEntity = {
        ...drag.startMap,
        obstacles: drag.startMap.obstacles.map((obstacle) =>
          obstacle.id === dragTarget.obstacleId ? nextObstacle : obstacle,
        ),
      }
      this.writeMap(next)
      this.notify()
      return true
    }

    const originalObstacle = drag.startMap.obstacles.find(
      (obstacle) => obstacle.id === dragTarget.obstacleId,
    )
    if (!originalObstacle || originalObstacle.vertices.length === 0) return false
    const anchor = originalObstacle.vertices[0]!
    const delta = { x: snappedTarget.x - anchor.x, y: snappedTarget.y - anchor.y }
    const vertices = originalObstacle.vertices.map((vertex) => ({
      x: vertex.x + delta.x,
      y: vertex.y + delta.y,
    }))
    if (vertices.some((vertex) => !isFinitePoint(vertex))) return false
    const currentObstacle = current.obstacles.find(
      (obstacle) => obstacle.id === dragTarget.obstacleId,
    )
    if (currentObstacle && sameVertices(currentObstacle.vertices, vertices)) return false
    const nextObstacle = { ...originalObstacle, vertices }
    const next: MapEntity = {
      ...drag.startMap,
      obstacles: drag.startMap.obstacles.map((obstacle) =>
        obstacle.id === dragTarget.obstacleId ? nextObstacle : obstacle,
      ),
    }
    this.writeMap(next)
    this.notify()
    return true
  }

  endDrag = (): boolean => {
    this.synchronize()
    const drag = this.currentDrag
    if (!drag) return false
    const current = this.binding.getMap()
    const changed = current !== null && !mapsEqual(drag.startMap, current)
    if (changed) {
      this.pastMaps.push(cloneMap(drag.startMap))
      this.futureMaps = []
    }
    this.currentDrag = null
    this.detachDragDom()
    this.currentIssue = null
    this.pruneSelection(current)
    this.notify()
    return changed
  }

  cancelDrag = (): boolean => {
    this.synchronize()
    const drag = this.currentDrag
    if (!drag) return false
    const current = this.binding.getMap()
    const changed = current !== null && !mapsEqual(drag.startMap, current)
    if (changed) {
      this.writeMap(cloneMap(drag.startMap))
    }
    this.currentDrag = null
    this.detachDragDom()
    this.currentIssue = null
    this.pruneSelection(this.binding.getMap())
    this.notify()
    return changed
  }

  deleteSelected = (): boolean => {
    this.synchronize()
    if (this.currentDrag) return false
    const selection = this.currentSelection
    if (!selection) return false
    if (selection.kind === 'point') {
      return this.deletePoint(selection.pointId)
    }
    if (selection.vertexIndex !== null) {
      return this.deleteObstacleVertex(selection.obstacleId, selection.vertexIndex)
    }
    return this.deleteObstacle(selection.obstacleId)
  }

  deletePoint = (pointId: string): boolean => {
    this.synchronize()
    if (this.currentDrag) return false
    const map = this.map
    if (!map) return false
    if (!map.points.some((point) => point.id === pointId)) return false
    const next: MapEntity = {
      ...map,
      points: map.points.filter((point) => point.id !== pointId),
    }
    if (this.currentSelection?.kind === 'point' && this.currentSelection.pointId === pointId) {
      this.currentSelection = null
    }
    this.commitMapChange(next)
    return true
  }

  deleteObstacle = (obstacleId: string): boolean => {
    this.synchronize()
    if (this.currentDrag) return false
    const map = this.map
    if (!map) return false
    if (!map.obstacles.some((obstacle) => obstacle.id === obstacleId)) return false
    const next: MapEntity = {
      ...map,
      obstacles: map.obstacles.filter((obstacle) => obstacle.id !== obstacleId),
    }
    if (
      this.currentSelection?.kind === 'obstacle' &&
      this.currentSelection.obstacleId === obstacleId
    ) {
      this.currentSelection = null
    }
    this.commitMapChange(next)
    return true
  }

  deleteObstacleVertex = (obstacleId: string, vertexIndex: number): boolean => {
    this.synchronize()
    if (this.currentDrag) return false
    const map = this.map
    if (!map) return false
    const obstacle = map.obstacles.find((item) => item.id === obstacleId)
    if (!obstacle) return false
    if (
      !Number.isInteger(vertexIndex) ||
      vertexIndex < 0 ||
      vertexIndex >= obstacle.vertices.length
    ) {
      return false
    }
    const minimum = obstacle.closed ? 3 : 2
    if (obstacle.vertices.length <= minimum) {
      this.setIssue(
        'INVALID_OBSTACLE',
        obstacle.closed
          ? 'Замкнутое препятствие должно содержать не менее трёх вершин'
          : 'Открытая стена должна содержать не менее двух вершин',
      )
      return false
    }
    const parsed = ObstacleSchema.safeParse({
      ...obstacle,
      vertices: obstacle.vertices.filter((_, index) => index !== vertexIndex),
    })
    if (!parsed.success) return false
    const next: MapEntity = {
      ...map,
      obstacles: map.obstacles.map((item) => (item.id === obstacleId ? parsed.data : item)),
    }
    if (
      this.currentSelection?.kind === 'obstacle' &&
      this.currentSelection.obstacleId === obstacleId &&
      this.currentSelection.vertexIndex !== null
    ) {
      this.currentSelection = { kind: 'obstacle', obstacleId, vertexIndex: null }
    }
    this.commitMapChange(next)
    return true
  }

  insertObstacleVertex = (
    obstacleId: string,
    vertexIndex: number,
    world: Vec2,
    options: { shiftKey?: boolean } = {},
  ): boolean => {
    this.synchronize()
    if (this.currentDrag) return false
    const map = this.map
    if (!map || !isFinitePoint(world)) return false
    const obstacle = map.obstacles.find((item) => item.id === obstacleId)
    if (!obstacle) return false
    if (
      !Number.isInteger(vertexIndex) ||
      vertexIndex < 0 ||
      vertexIndex > obstacle.vertices.length
    ) {
      return false
    }
    const target = this.applySnapping(world, options.shiftKey ?? false, map.bounds)
    const vertices = [...obstacle.vertices]
    vertices.splice(vertexIndex, 0, target)
    const parsed = ObstacleSchema.safeParse({ ...obstacle, vertices })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_OBSTACLE',
        parsed.error.issues[0]?.message ?? 'Некорректное препятствие',
      )
      return false
    }
    const next: MapEntity = {
      ...map,
      obstacles: map.obstacles.map((item) => (item.id === obstacleId ? parsed.data : item)),
    }
    if (
      this.currentSelection?.kind === 'obstacle' &&
      this.currentSelection.obstacleId === obstacleId &&
      this.currentSelection.vertexIndex !== null &&
      this.currentSelection.vertexIndex >= vertexIndex
    ) {
      this.currentSelection = {
        kind: 'obstacle',
        obstacleId,
        vertexIndex: this.currentSelection.vertexIndex + 1,
      }
    }
    this.commitMapChange(next)
    return true
  }

  movePointTo = (
    pointId: string,
    world: Vec2,
    options: { shiftKey?: boolean } = {},
  ): boolean => {
    this.synchronize()
    const map = this.map
    if (!map || !isFinitePoint(world)) return false
    const point = map.points.find((item) => item.id === pointId)
    if (!point) return false
    const target = this.applySnapping(world, options.shiftKey ?? false, map.bounds)
    if (!isFinitePoint(target)) return false
    const placement = checkPointPlacement(map, target)
    if (!placement.allowed) {
      const reason = placement.reason ?? 'INVALID_POSITION'
      this.setIssue(reason, placementMessage(reason))
      return false
    }
    const parsed = MapPointSchema.safeParse({ ...point, position: target })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_POINT',
        parsed.error.issues[0]?.message ?? 'Некорректная точка',
      )
      return false
    }
    const next: MapEntity = {
      ...map,
      points: map.points.map((item) => (item.id === pointId ? parsed.data : item)),
    }
    this.commitMapChange(next)
    return true
  }

  moveVertexTo = (
    obstacleId: string,
    vertexIndex: number,
    world: Vec2,
    options: { shiftKey?: boolean } = {},
  ): boolean => {
    this.synchronize()
    const map = this.map
    if (!map || !isFinitePoint(world)) return false
    const obstacle = map.obstacles.find((item) => item.id === obstacleId)
    if (!obstacle) return false
    if (
      !Number.isInteger(vertexIndex) ||
      vertexIndex < 0 ||
      vertexIndex >= obstacle.vertices.length
    ) {
      return false
    }
    const target = this.applySnapping(world, options.shiftKey ?? false, map.bounds)
    if (!isFinitePoint(target)) return false
    const vertices = obstacle.vertices.map((vertex, index) =>
      index === vertexIndex ? target : { ...vertex },
    )
    const parsed = ObstacleSchema.safeParse({ ...obstacle, vertices })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_OBSTACLE',
        parsed.error.issues[0]?.message ?? 'Некорректное препятствие',
      )
      return false
    }
    const next: MapEntity = {
      ...map,
      obstacles: map.obstacles.map((item) => (item.id === obstacleId ? parsed.data : item)),
    }
    this.commitMapChange(next)
    return true
  }

  moveObstacleBy = (obstacleId: string, delta: Vec2): boolean => {
    this.synchronize()
    const map = this.map
    if (!map || !isFinitePoint(delta)) return false
    const obstacle = map.obstacles.find((item) => item.id === obstacleId)
    if (!obstacle) return false
    const vertices = obstacle.vertices.map((vertex) => ({
      x: vertex.x + delta.x,
      y: vertex.y + delta.y,
    }))
    if (vertices.some((vertex) => !isFinitePoint(vertex))) return false
    const parsed = ObstacleSchema.safeParse({ ...obstacle, vertices })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_OBSTACLE',
        parsed.error.issues[0]?.message ?? 'Некорректное препятствие',
      )
      return false
    }
    const next: MapEntity = {
      ...map,
      obstacles: map.obstacles.map((item) => (item.id === obstacleId ? parsed.data : item)),
    }
    this.commitMapChange(next)
    return true
  }

  updateMapProperties = (patch: {
    name?: string
    bounds?: MapEntity['bounds']
  }): boolean => {
    this.synchronize()
    const map = this.map
    if (!map) return false
    const parsed = MapSchema.safeParse({
      ...map,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.bounds !== undefined ? { bounds: { ...patch.bounds } } : {}),
    })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_MAP',
        parsed.error.issues[0]?.message ?? 'Некорректные свойства карты',
      )
      return false
    }
    this.commitMapChange(parsed.data)
    return true
  }

  updatePointName = (pointId: string, name: string): boolean => {
    this.synchronize()
    const map = this.map
    if (!map) return false
    const point = map.points.find((item) => item.id === pointId)
    if (!point) return false
    const parsed = MapPointSchema.safeParse({ ...point, name })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_POINT',
        parsed.error.issues[0]?.message ?? 'Некорректное имя точки',
      )
      return false
    }
    const next: MapEntity = {
      ...map,
      points: map.points.map((item) => (item.id === pointId ? parsed.data : item)),
    }
    this.commitMapChange(next)
    return true
  }

  updateObstacleName = (obstacleId: string, name: string): boolean => {
    this.synchronize()
    const map = this.map
    if (!map) return false
    const obstacle = map.obstacles.find((item) => item.id === obstacleId)
    if (!obstacle) return false
    const parsed = ObstacleSchema.safeParse({ ...obstacle, name })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_OBSTACLE',
        parsed.error.issues[0]?.message ?? 'Некорректное имя препятствия',
      )
      return false
    }
    const next: MapEntity = {
      ...map,
      obstacles: map.obstacles.map((item) => (item.id === obstacleId ? parsed.data : item)),
    }
    this.commitMapChange(next)
    return true
  }

  updatePointRoom = (pointId: string, patch: Partial<MapPoint['room']>): boolean => {
    this.synchronize()
    const map = this.map
    if (!map) return false
    const point = map.points.find((item) => item.id === pointId)
    if (!point) return false
    const parsed = MapPointSchema.safeParse({
      ...point,
      room: { ...point.room, ...patch },
    })
    if (!parsed.success) {
      this.setIssue(
        'INVALID_POINT',
        parsed.error.issues[0]?.message ?? 'Некорректные параметры помещения',
      )
      return false
    }
    const next: MapEntity = {
      ...map,
      points: map.points.map((item) => (item.id === pointId ? parsed.data : item)),
    }
    this.commitMapChange(next)
    return true
  }

  undo = (): boolean => {
    this.synchronize()
    if (!this.historyAvailable() || this.pastMaps.length === 0) return false
    const current = this.binding.getMap()
    if (!current) return false
    const previous = this.pastMaps.pop()!
    this.futureMaps.push(cloneMap(current))
    const restored = cloneMap(previous)
    this.writeMap(restored)
    this.currentIssue = null
    this.pruneSelection(restored)
    this.notify()
    return true
  }

  redo = (): boolean => {
    this.synchronize()
    if (!this.historyAvailable() || this.futureMaps.length === 0) return false
    const current = this.binding.getMap()
    if (!current) return false
    const next = this.futureMaps.pop()!
    this.pastMaps.push(cloneMap(current))
    const restored = cloneMap(next)
    this.writeMap(restored)
    this.currentIssue = null
    this.pruneSelection(restored)
    this.notify()
    return true
  }

  resetHistory = (): void => {
    this.synchronize()
    const hadHistory = this.pastMaps.length > 0 || this.futureMaps.length > 0
    this.pastMaps = []
    this.futureMaps = []
    if (hadHistory) this.notify()
  }

  handleKeyDown = (event: MapEditorKeyEvent): boolean => {
    this.synchronize()
    if (this.interactionLocked) return false
    if (event.defaultPrevented) return false
    if (isEditableTarget(event.target)) return false
    const key = event.key

    if (this.currentMode === 'create-obstacle') {
      if (key === 'Enter') {
        event.preventDefault?.()
        this.finishObstacleDraft()
        return true
      }
      if (key === 'Escape') {
        event.preventDefault?.()
        this.cancelObstacleDraft()
        return true
      }
    }

    if (this.currentMode === 'create-point' && key === 'Escape') {
      event.preventDefault?.()
      this.cancelPointTool()
      return true
    }

    const modifier = Boolean(event.ctrlKey || event.metaKey)
    if (modifier && key.toLowerCase() === 'z') {
      if (!this.historyAvailable()) return false
      event.preventDefault?.()
      if (event.shiftKey) this.redo()
      else this.undo()
      return true
    }
    if (modifier && key.toLowerCase() === 'y') {
      if (!this.historyAvailable()) return false
      event.preventDefault?.()
      this.redo()
      return true
    }

    if (key === 'Escape') {
      if (this.currentDrag) {
        event.preventDefault?.()
        this.cancelDrag()
        return true
      }
      if (this.currentSelection) {
        event.preventDefault?.()
        this.clearSelection()
        return true
      }
      return false
    }

    if (key === 'Delete' || key === 'Backspace') {
      if (!this.currentSelection || this.currentDrag) return false
      event.preventDefault?.()
      this.deleteSelected()
      return true
    }

    return false
  }

  private handlePointerDown(event: CanvasPointerEvent): void {
    this.synchronize()
    if (this.interactionLocked) return
    if (this.currentMode === 'create-obstacle') {
      if (event.button === 2) {
        this.removeLastObstacleVertexOrCancel()
        return
      }
      if (event.button !== 0) return
      const original = event.originalEvent as
        | (PointerEvent & { currentTarget?: EventTarget | null })
        | undefined
      this.attachObstacleDoubleClickListener(original?.currentTarget ?? null)
      if (this.addObstacleVertex(event.world, { shiftKey: event.shiftKey })) {
        this.lastObstaclePointerVertexCount =
          this.currentObstacleDraft?.vertices.length ?? null
      }
      return
    }

    if (this.currentMode === 'create-point') {
      if (event.button !== 0) return
      this.placePoint(event.world, { shiftKey: event.shiftKey })
      return
    }

    if (event.button !== 0) return
    const hit = this.hitTest(event.world)
    if (!hit) {
      this.clearSelection()
      return
    }
    const target: MapEditorDragTarget =
      hit.kind === 'vertex'
        ? { kind: 'vertex', obstacleId: hit.obstacleId, vertexIndex: hit.vertexIndex }
        : hit.kind === 'point'
          ? { kind: 'point', pointId: hit.pointId }
          : { kind: 'obstacle', obstacleId: hit.obstacleId }
    if (this.beginDrag(target, event.world, { pointerId: event.pointerId })) {
      const original = event.originalEvent as
        | (PointerEvent & { currentTarget?: EventTarget | null })
        | undefined
      this.attachDragPointerCapture(original?.currentTarget ?? null, event.pointerId)
    }
  }

  private handlePointerMove(event: CanvasPointerEvent): void {
    this.synchronize()
    if (this.interactionLocked) return
    const drag = this.currentDrag
    if (!drag) return
    if (drag.pointerId !== null && drag.pointerId !== event.pointerId) return
    if (event.buttons === 0) {
      this.endDrag()
      return
    }
    this.updateDrag(event.world, { shiftKey: event.shiftKey })
  }

  private handlePointerUp(event: CanvasPointerEvent): void {
    this.synchronize()
    if (this.interactionLocked) return
    const drag = this.currentDrag
    if (!drag) return
    if (drag.pointerId !== null && drag.pointerId !== event.pointerId) return
    if (event.button !== 0) return
    const moved =
      drag.moved || !samePoint(event.world, drag.pointerStartWorld)
    if (moved) {
      this.updateDrag(event.world, { shiftKey: event.shiftKey })
    }
    this.endDrag()
  }

  private handlePointerCancel(event: CanvasPointerEvent): void {
    this.synchronize()
    if (this.interactionLocked) return
    const drag = this.currentDrag
    if (!drag) return
    if (drag.pointerId !== null && drag.pointerId !== event.pointerId) return
    this.cancelDrag()
  }

  private attachObstacleDoubleClickListener(target: EventTarget | null): void {
    if (!target || typeof target.addEventListener !== 'function') return
    if (this.obstacleDoubleClickTarget === target) return
    this.detachObstacleDoubleClickListener()
    this.obstacleDoubleClickTarget = target
    target.addEventListener('dblclick', this.handleNativeDoubleClick)
  }

  private detachObstacleDoubleClickListener(): void {
    const target = this.obstacleDoubleClickTarget
    if (!target) return
    this.obstacleDoubleClickTarget = null
    target.removeEventListener('dblclick', this.handleNativeDoubleClick)
  }

  private attachDragPointerCapture(target: EventTarget | null, pointerId: number): void {
    this.detachDragCaptureElement()
    if (target) {
      const element = target as PointerCaptureElement
      this.dragCaptureElement = element
      element.addEventListener('lostpointercapture', this.handleDragLostPointerCapture)
      if (typeof element.setPointerCapture === 'function') {
        try {
          element.setPointerCapture(pointerId)
        } catch {
          // Синтетические события и тестовая среда могут не поддерживать захват.
        }
      }
    }
    this.dragCapturePointerId = pointerId
  }

  private detachDragCaptureElement(): void {
    const element = this.dragCaptureElement
    const pointerId = this.dragCapturePointerId
    this.dragCaptureElement = null
    this.dragCapturePointerId = null
    if (!element) return
    element.removeEventListener('lostpointercapture', this.handleDragLostPointerCapture)
    if (
      pointerId !== null &&
      typeof element.hasPointerCapture === 'function' &&
      typeof element.releasePointerCapture === 'function'
    ) {
      try {
        if (element.hasPointerCapture(pointerId)) {
          element.releasePointerCapture(pointerId)
        }
      } catch {
        // Захват мог быть уже потерян браузером.
      }
    }
  }

  private attachDragWindowListeners(): void {
    if (this.dragWindowListenersAttached) return
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return
    }
    this.dragWindowListenersAttached = true
    window.addEventListener('blur', this.handleDragWindowBlur)
    window.addEventListener('pointerup', this.handleDragWindowPointerUp)
    window.addEventListener('pointercancel', this.handleDragWindowPointerCancel)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleDragVisibilityChange)
    }
  }

  private detachDragWindowListeners(): void {
    if (!this.dragWindowListenersAttached) return
    this.dragWindowListenersAttached = false
    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', this.handleDragWindowBlur)
      window.removeEventListener('pointerup', this.handleDragWindowPointerUp)
      window.removeEventListener('pointercancel', this.handleDragWindowPointerCancel)
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleDragVisibilityChange)
    }
  }

  private detachDragDom(): void {
    this.detachDragWindowListeners()
    this.detachDragCaptureElement()
  }

  private applySnapping(
    world: Vec2,
    shiftKey: boolean,
    bounds?: MapEntity['bounds'],
  ): Vec2 {
    if (!shouldSnapToGrid(this.snapToGridEnabled, shiftKey)) {
      return { x: world.x, y: world.y }
    }
    const origin = bounds ? { x: bounds.x, y: bounds.y } : { x: 0, y: 0 }
    return snapPointToGrid(world, this.gridStep, origin)
  }

  private historyAvailable(): boolean {
    return (
      this.currentDrag === null &&
      this.currentMode === 'select' &&
      this.currentObstacleDraft === null &&
      this.currentPointTool === null
    )
  }

  private writeMap(next: MapEntity): void {
    this.lastWrittenMap = next
    this.binding.setMap(next)
    const stored = this.binding.getMap()
    if (stored) {
      this.lastWrittenMap = stored
      this.lastObservedMap = stored
    }
    this.cachedValidationMap = null
    this.cachedValidation = null
  }

  private commitMapChange(next: MapEntity): boolean {
    if (this.currentDrag) return false
    const current = this.binding.getMap()
    const hadIssue = this.currentIssue !== null
    this.currentIssue = null
    if (!current || mapsEqual(current, next)) {
      if (hadIssue) this.notify()
      return false
    }
    this.pastMaps.push(cloneMap(current))
    this.futureMaps = []
    this.writeMap(next)
    this.notify()
    return true
  }

  private setIssue(code: string, message: string): void {
    if (this.currentIssue?.code === code && this.currentIssue.message === message) return
    this.currentIssue = { code, message }
    this.notify()
  }

  private clearIssueSilently(): void {
    this.currentIssue = null
  }

  private pruneSelection(map: MapEntity | null): void {
    const selection = this.currentSelection
    if (!selection) return
    if (!map) {
      this.currentSelection = null
      return
    }
    if (selection.kind === 'point') {
      if (!map.points.some((point) => point.id === selection.pointId)) {
        this.currentSelection = null
      }
      return
    }
    const obstacle = map.obstacles.find((item) => item.id === selection.obstacleId)
    if (!obstacle) {
      this.currentSelection = null
      return
    }
    if (
      selection.vertexIndex !== null &&
      (selection.vertexIndex < 0 || selection.vertexIndex >= obstacle.vertices.length)
    ) {
      this.currentSelection = {
        kind: 'obstacle',
        obstacleId: selection.obstacleId,
        vertexIndex: null,
      }
    }
  }

  private synchronize(): boolean {
    const stored = this.binding.getMap()
    const generation = this.binding.getGeneration?.()
    if (generation !== undefined && generation !== this.lastObservedGeneration) {
      this.resetForExternalMap(stored, generation)
      return true
    }
    if (stored === this.lastObservedMap) return false

    if (stored !== null && this.lastWrittenMap !== null) {
      if (stored === this.lastWrittenMap) {
        this.lastObservedMap = stored
        return false
      }
      if (stored.id === this.lastWrittenMap.id && mapsEqual(stored, this.lastWrittenMap)) {
        this.lastObservedMap = stored
        this.lastWrittenMap = stored
        return false
      }
    }
    if (
      stored !== null &&
      this.lastObservedMap !== null &&
      stored.id === this.lastObservedMap.id &&
      mapsEqual(stored, this.lastObservedMap)
    ) {
      this.lastObservedMap = stored
      this.lastWrittenMap = stored
      return false
    }
    if (stored === null && this.lastObservedMap === null) return false

    this.resetForExternalMap(stored, generation)
    return true
  }

  private resetForExternalMap(
    map: MapEntity | null,
    generation: number | undefined = this.lastObservedGeneration,
  ): void {
    this.pastMaps = []
    this.futureMaps = []
    this.currentMode = 'select'
    this.currentObstacleDraft = null
    this.currentPointTool = null
    this.currentSelection = null
    this.currentDrag = null
    this.detachDragDom()
    this.detachObstacleDoubleClickListener()
    this.lastObstaclePointerVertexCount = null
    this.currentIssue = null
    this.lastObservedMap = map
    this.lastWrittenMap = map
    this.lastObservedGeneration = generation
    this.cachedValidationMap = null
    this.cachedValidation = null
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener()
    }
  }
}

function cloneSelection(selection: MapEditorSelection): MapEditorSelection {
  return selection.kind === 'point'
    ? { kind: 'point', pointId: selection.pointId }
    : {
        kind: 'obstacle',
        obstacleId: selection.obstacleId,
        vertexIndex: selection.vertexIndex,
      }
}

function selectionFromHit(hit: MapEditorHit): MapEditorSelection {
  if (hit.kind === 'point') return { kind: 'point', pointId: hit.pointId }
  if (hit.kind === 'vertex') {
    return {
      kind: 'obstacle',
      obstacleId: hit.obstacleId,
      vertexIndex: hit.vertexIndex,
    }
  }
  return { kind: 'obstacle', obstacleId: hit.obstacleId, vertexIndex: null }
}

function sameVertices(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (!samePoint(a[index]!, b[index]!)) return false
  }
  return true
}

export function createMapEditor(
  binding: MapEditorBinding,
  options: MapEditorOptions = {},
): MapEditorController {
  return new MapEditorController(binding, options)
}

