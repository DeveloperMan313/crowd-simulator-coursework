import type { Vec2 } from '@/models/common'
import type { MapBounds } from '@/models/map'
import {
  DEFAULT_CAMERA_LIMITS,
  DEFAULT_FIT_PADDING,
  DEFAULT_KEYBOARD_PAN_SPEED,
  camerasEqual,
  clampZoom,
  devicePixelToScreen,
  devicePixelToWorld,
  fitBounds,
  normalizeViewport,
  normalizeWheelDelta,
  panCameraByScreenDelta,
  screenToDevicePixel,
  screenToWorld,
  stepCameraFromInput,
  wheelZoomFactor,
  worldToDevicePixel,
  worldToScreen,
  zoomAtScreenPoint,
  type CameraLimits,
  type CameraState,
  type CanvasViewport,
  type PanInput,
} from './camera'

export type PanDirection = 'up' | 'down' | 'left' | 'right'

export const KEY_DIRECTIONS: Readonly<Record<string, PanDirection>> = {
  KeyW: 'up',
  KeyS: 'down',
  KeyA: 'left',
  KeyD: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
}

export interface CanvasPointerEvent {
  pointerId: number
  button: number
  buttons: number
  clientX: number
  clientY: number
  /** Координаты в CSS-пикселях относительно левого верхнего угла canvas. */
  screen: Vec2
  /** Мировые координаты (метры) через общий контракт преобразований. */
  world: Vec2
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
  originalEvent: PointerEvent
}

export interface CanvasToolHandlers {
  onPointerDown?: (event: CanvasPointerEvent) => void
  onPointerMove?: (event: CanvasPointerEvent) => void
  onPointerUp?: (event: CanvasPointerEvent) => void
  onPointerCancel?: (event: CanvasPointerEvent) => void
}

export interface CameraControllerOptions {
  camera?: CameraState
  viewport?: CanvasViewport
  limits?: CameraLimits
  fitPadding?: number
  keyboardPanSpeed?: number
  onCameraChange?: (camera: CameraState, viewport: CanvasViewport) => void
  toolHandlers?: CanvasToolHandlers
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

/**
 * Поля ввода текста/чисел и другие элементы с текстовым редактированием.
 * Нетекстовые контролы (checkbox, radio, range, file и т. п.) не должны
 * блокировать управление камерой при наведении на canvas, но их обычная
 * клавиатурная активация вне canvas сохраняется.
 */
function isTextEntryElement(element: Element | null): boolean {
  if (!element) return false
  if (element instanceof HTMLElement && element.isContentEditable) return true
  const tagName = element.tagName
  if (tagName === 'TEXTAREA' || tagName === 'SELECT') return true
  if (tagName !== 'INPUT') return false
  const type =
    element instanceof HTMLInputElement
      ? element.type.toLowerCase()
      : (element.getAttribute('type') ?? 'text').toLowerCase()
  return !NON_TEXT_INPUT_TYPES.has(type)
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  return target instanceof Element && isTextEntryElement(target)
}

function cloneCamera(camera: CameraState): CameraState {
  return { center: { x: camera.center.x, y: camera.center.y }, zoom: camera.zoom }
}

function boundsKey(bounds: MapBounds): string {
  return `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`
}

/**
 * Общий контроллер камеры для всех картографических canvas.
 * Управляет состоянием камеры, преобразованиями world↔screen и вводом:
 * WASD/стрелки, колесо к курсору, Space+ЛКМ и средняя кнопка.
 * Жесты панорамы перехватываются до обработчиков инструментов.
 */
export class CameraController {
  private cameraState: CameraState
  private viewportState: CanvasViewport
  private readonly limits: CameraLimits
  private readonly fitPadding: number
  private readonly keyboardPanSpeed: number
  private readonly onCameraChange?: (camera: CameraState, viewport: CanvasViewport) => void
  private toolHandlers: CanvasToolHandlers

  private element: HTMLElement | null = null
  private pressedDirections = new Set<PanDirection>()
  private spaceHeld = false
  private spaceCaptured = false
  private panPointerId: number | null = null
  private lastPanClient: Vec2 | null = null
  private suppressedPointerIds = new Set<number>()
  private pointerInsideCanvas = false
  private disposed = false

  private contentBounds: MapBounds | null = null
  private currentBoundsKey: string | null = null
  private contentFramed = false

  constructor(options: CameraControllerOptions = {}) {
    this.cameraState = cloneCamera(options.camera ?? { center: { x: 0, y: 0 }, zoom: 1 })
    this.viewportState = normalizeViewport(options.viewport ?? { cssWidth: 0, cssHeight: 0, dpr: 1 })
    this.limits = options.limits ?? DEFAULT_CAMERA_LIMITS
    this.fitPadding = options.fitPadding ?? DEFAULT_FIT_PADDING
    this.keyboardPanSpeed = options.keyboardPanSpeed ?? DEFAULT_KEYBOARD_PAN_SPEED
    this.onCameraChange = options.onCameraChange
    this.toolHandlers = options.toolHandlers ?? {}
  }

  get camera(): CameraState {
    return cloneCamera(this.cameraState)
  }

  get viewport(): CanvasViewport {
    return { ...this.viewportState }
  }

  get isPanning(): boolean {
    return this.panPointerId !== null
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  setToolHandlers(handlers: CanvasToolHandlers): void {
    this.toolHandlers = handlers
  }

  worldToScreen(world: Vec2): Vec2 {
    return worldToScreen(world, this.cameraState, this.viewportState)
  }

  screenToWorld(screen: Vec2): Vec2 {
    return screenToWorld(screen, this.cameraState, this.viewportState)
  }

  worldToDevicePixel(world: Vec2): Vec2 {
    return worldToDevicePixel(world, this.cameraState, this.viewportState)
  }

  devicePixelToWorld(devicePixel: Vec2): Vec2 {
    return devicePixelToWorld(devicePixel, this.cameraState, this.viewportState)
  }

  screenToDevicePixel(screen: Vec2): Vec2 {
    return screenToDevicePixel(screen, this.viewportState)
  }

  devicePixelToScreen(devicePixel: Vec2): Vec2 {
    return devicePixelToScreen(devicePixel, this.viewportState)
  }

  clientToScreen(clientX: number, clientY: number): Vec2 {
    if (!this.element) return { x: clientX, y: clientY }
    const rect = this.element.getBoundingClientRect()
    return {
      x: clientX - rect.left - this.element.clientLeft,
      y: clientY - rect.top - this.element.clientTop,
    }
  }

  clientToWorld(clientX: number, clientY: number): Vec2 {
    return this.screenToWorld(this.clientToScreen(clientX, clientY))
  }

  attach(element: HTMLElement): void {
    if (this.disposed) return
    if (this.element) this.detach()
    this.element = element

    element.addEventListener('pointerdown', this.handlePointerDown)
    element.addEventListener('pointermove', this.handlePointerMove)
    element.addEventListener('pointerup', this.handlePointerUp)
    element.addEventListener('pointercancel', this.handlePointerCancel)
    element.addEventListener('lostpointercapture', this.handleLostPointerCapture)
    element.addEventListener('wheel', this.handleWheel, { passive: false })
    element.addEventListener('auxclick', this.handleAuxClick)
    element.addEventListener('mousedown', this.handleMouseDown)
    element.addEventListener('pointerenter', this.handlePointerEnter)
    element.addEventListener('pointerleave', this.handlePointerLeave)

    window.addEventListener('keydown', this.handleKeyDown)
    window.addEventListener('keyup', this.handleKeyUp)
    window.addEventListener('blur', this.handleWindowBlur)
    document.addEventListener('visibilitychange', this.handleVisibilityChange)
    document.addEventListener('focusin', this.handleFocusIn)
  }

  detach(): void {
    const element = this.element
    if (!element) return
    this.element = null

    element.removeEventListener('pointerdown', this.handlePointerDown)
    element.removeEventListener('pointermove', this.handlePointerMove)
    element.removeEventListener('pointerup', this.handlePointerUp)
    element.removeEventListener('pointercancel', this.handlePointerCancel)
    element.removeEventListener('lostpointercapture', this.handleLostPointerCapture)
    element.removeEventListener('wheel', this.handleWheel)
    element.removeEventListener('auxclick', this.handleAuxClick)
    element.removeEventListener('mousedown', this.handleMouseDown)
    element.removeEventListener('pointerenter', this.handlePointerEnter)
    element.removeEventListener('pointerleave', this.handlePointerLeave)
    this.pointerInsideCanvas = false

    window.removeEventListener('keydown', this.handleKeyDown)
    window.removeEventListener('keyup', this.handleKeyUp)
    window.removeEventListener('blur', this.handleWindowBlur)
    document.removeEventListener('visibilitychange', this.handleVisibilityChange)
    document.removeEventListener('focusin', this.handleFocusIn)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearKeyboardState()
    this.endPan()
    this.detach()
    this.toolHandlers = {}
  }

  setContentBounds(bounds: MapBounds | null): void {
    if (!bounds) {
      this.contentBounds = null
      this.currentBoundsKey = null
      this.contentFramed = false
      return
    }
    const key = boundsKey(bounds)
    this.contentBounds = bounds
    if (key === this.currentBoundsKey) return
    this.currentBoundsKey = key
    this.contentFramed = false
    this.fitToContent()
  }

  fitToContent(): void {
    if (!this.contentBounds) return
    if (this.viewportState.cssWidth <= 0 || this.viewportState.cssHeight <= 0) return
    const next = fitBounds(this.contentBounds, this.viewportState, this.fitPadding, this.limits)
    this.contentFramed = true
    this.setCamera(next)
  }

  setViewport(cssWidth: number, cssHeight: number, dpr: number): void {
    const next = normalizeViewport({ cssWidth, cssHeight, dpr })
    if (
      next.cssWidth === this.viewportState.cssWidth &&
      next.cssHeight === this.viewportState.cssHeight &&
      next.dpr === this.viewportState.dpr
    ) {
      return
    }
    this.viewportState = next
    if (!this.contentFramed && this.contentBounds) {
      this.fitToContent()
    }
    this.emitChange()
  }

  setCamera(camera: CameraState): void {
    const next: CameraState = {
      center: { x: camera.center.x, y: camera.center.y },
      zoom: clampZoom(camera.zoom, this.limits),
    }
    if (!Number.isFinite(next.center.x) || !Number.isFinite(next.center.y)) return
    if (camerasEqual(this.cameraState, next)) return
    this.cameraState = next
    this.emitChange()
  }

  panByScreenDelta(deltaX: number, deltaY: number): void {
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return
    this.setCamera(panCameraByScreenDelta(this.cameraState, deltaX, deltaY))
  }

  zoomAtScreenPoint(screenPoint: Vec2, factor: number): void {
    this.setCamera(
      zoomAtScreenPoint(this.cameraState, screenPoint, factor, this.viewportState, this.limits),
    )
  }

  /** Продвинуть движение камеры от удерживаемых клавиш. */
  update(deltaSeconds: number): void {
    if (this.disposed || this.pressedDirections.size === 0) return
    if (!this.canUseKeyboard()) {
      this.pressedDirections.clear()
      return
    }
    const input: PanInput = {
      up: this.pressedDirections.has('up'),
      down: this.pressedDirections.has('down'),
      left: this.pressedDirections.has('left'),
      right: this.pressedDirections.has('right'),
    }
    const next = stepCameraFromInput(
      this.cameraState,
      input,
      deltaSeconds,
      this.keyboardPanSpeed,
    )
    if (next !== this.cameraState) {
      this.setCamera(next)
    }
  }

  private emitChange(): void {
    this.onCameraChange?.(this.camera, this.viewport)
  }

  private clearKeyboardState(): void {
    this.pressedDirections.clear()
    this.spaceHeld = false
    this.spaceCaptured = false
  }

  private canUseKeyboard(): boolean {
    if (this.disposed) return false
    if (typeof document === 'undefined') return true
    const active = document.activeElement
    if (isTextEntryElement(active)) return false
    if (!this.element) return true
    if (active === this.element || this.element.contains(active)) return true
    if (this.pointerInsideCanvas) return true
    return active === null || active === document.body || active === document.documentElement
  }

  private shouldHandleKeyboard(event: KeyboardEvent): boolean {
    if (this.disposed || event.defaultPrevented) return false
    if (isTextEntryTarget(event.target)) return false
    if (typeof document !== 'undefined' && isTextEntryElement(document.activeElement)) return false
    return this.canUseKeyboard()
  }

  /**
   * Фокус находится на внешнем элементе (кнопка, чекбокс и т. п.), а не на
   * canvas и не в нейтральном месте документа. Панорама Space+ЛКМ может
   * перехватить такое нажатие только в момент фактического pointerdown,
   * но одиночный Space должен сохранить нативную активацию контрола.
   */
  private hasExternalKeyboardFocus(event: KeyboardEvent): boolean {
    const isOutsideCanvas = (element: Element): boolean => {
      if (typeof document !== 'undefined') {
        if (element === document.body || element === document.documentElement) return false
      }
      if (!this.element) return true
      return element !== this.element && !this.element.contains(element)
    }

    if (typeof document !== 'undefined') {
      const active = document.activeElement
      if (active instanceof Element && isOutsideCanvas(active)) return true
    }
    const target = event.target
    if (target instanceof Element && isOutsideCanvas(target)) return true
    return false
  }

  private focusCanvas(): void {
    if (!this.element || typeof document === 'undefined') return
    if (isTextEntryElement(document.activeElement)) return
    if (!this.element.contains(document.activeElement)) {
      this.element.focus({ preventScroll: true })
    }
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed || event.defaultPrevented) return
    if (isTextEntryTarget(event.target)) return
    if (typeof document !== 'undefined' && isTextEntryElement(document.activeElement)) return

    if (event.code === 'Space') {
      const externalFocus = this.hasExternalKeyboardFocus(event)
      const handled = !externalFocus && this.shouldHandleKeyboard(event)
      // spaceHeld отслеживает физическое удержание клавиши, а spaceCaptured —
      // только фактический захват панорамой (canvas/нейтральный фокус или
      // уже начавшийся жест Space+ЛКМ). Внешний контрол не подавляется
      // из-за одного наведения указателя на canvas.
      this.spaceHeld = true
      this.spaceCaptured = handled
      if (handled) event.preventDefault()
      return
    }

    if (!this.shouldHandleKeyboard(event)) return
    const direction = KEY_DIRECTIONS[event.code]
    if (!direction) return
    this.pressedDirections.add(direction)
    event.preventDefault()
  }

  private handleKeyUp = (event: KeyboardEvent): void => {
    if (event.code === 'Space') {
      if (this.spaceHeld) {
        const captured = this.spaceCaptured
        this.spaceHeld = false
        this.spaceCaptured = false
        if (captured) event.preventDefault()
      }
      return
    }

    const direction = KEY_DIRECTIONS[event.code]
    if (!direction) return
    if (this.pressedDirections.delete(direction) && this.shouldHandleKeyboard(event)) {
      event.preventDefault()
    }
  }

  private handleWindowBlur = (): void => {
    this.clearKeyboardState()
    this.endPan(true)
  }

  private handleVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.clearKeyboardState()
      this.endPan(true)
    }
  }

  private handleFocusIn = (event: FocusEvent): void => {
    if (isTextEntryTarget(event.target)) {
      this.clearKeyboardState()
      return
    }
    const target = event.target
    if (this.element && target instanceof Node && !this.element.contains(target)) {
      this.clearKeyboardState()
    }
  }

  private startPan(event: PointerEvent): void {
    event.preventDefault()
    this.focusCanvas()
    this.suppressedPointerIds.delete(event.pointerId)
    this.panPointerId = event.pointerId
    this.lastPanClient = { x: event.clientX, y: event.clientY }
    if (this.element && typeof this.element.setPointerCapture === 'function') {
      try {
        this.element.setPointerCapture(event.pointerId)
      } catch {
        // Синтетические события в тестах могут не поддерживать захват указателя.
      }
    }
  }

  private endPan(suppressRemainingEvents = false): void {
    const pointerId = this.panPointerId
    if (suppressRemainingEvents && pointerId !== null) {
      this.suppressedPointerIds.add(pointerId)
    }
    this.panPointerId = null
    this.lastPanClient = null
    if (pointerId === null || !this.element) return
    if (typeof this.element.hasPointerCapture === 'function') {
      try {
        if (this.element.hasPointerCapture(pointerId)) {
          this.element.releasePointerCapture(pointerId)
        }
      } catch {
        // Игнорируем, если захват уже потерян.
      }
    }
  }

  private buildPointerEvent(event: PointerEvent): CanvasPointerEvent {
    const screen = this.clientToScreen(event.clientX, event.clientY)
    const world = screenToWorld(screen, this.cameraState, this.viewportState)
    return {
      pointerId: event.pointerId,
      button: event.button,
      buttons: event.buttons,
      clientX: event.clientX,
      clientY: event.clientY,
      screen,
      world,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      originalEvent: event,
    }
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed) return
    const spacePan = event.button === 0 && this.spaceHeld
    const isPanGesture = event.button === 1 || spacePan
    if (isPanGesture) {
      if (spacePan) this.spaceCaptured = true
      this.startPan(event)
      return
    }
    if (event.button === 0 && !isTextEntryTarget(event.target)) {
      this.focusCanvas()
    }
    this.toolHandlers.onPointerDown?.(this.buildPointerEvent(event))
  }

  private handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed) return
    if (this.panPointerId !== null) {
      if (event.pointerId !== this.panPointerId || !this.lastPanClient) return
      event.preventDefault()
      const deltaX = event.clientX - this.lastPanClient.x
      const deltaY = event.clientY - this.lastPanClient.y
      this.lastPanClient = { x: event.clientX, y: event.clientY }
      this.panByScreenDelta(deltaX, deltaY)
      return
    }
    if (this.suppressedPointerIds.has(event.pointerId)) return
    this.toolHandlers.onPointerMove?.(this.buildPointerEvent(event))
  }

  private handlePointerUp = (event: PointerEvent): void => {
    if (this.disposed) return
    if (this.panPointerId !== null) {
      if (event.pointerId !== this.panPointerId) return
      event.preventDefault()
      this.endPan()
      return
    }
    if (this.suppressedPointerIds.delete(event.pointerId)) return
    this.toolHandlers.onPointerUp?.(this.buildPointerEvent(event))
  }

  private handlePointerCancel = (event: PointerEvent): void => {
    if (this.disposed) return
    if (this.panPointerId === event.pointerId) {
      this.endPan()
      return
    }
    if (this.panPointerId !== null) return
    if (this.suppressedPointerIds.delete(event.pointerId)) return
    this.toolHandlers.onPointerCancel?.(this.buildPointerEvent(event))
  }

  private handleLostPointerCapture = (event: PointerEvent): void => {
    if (this.disposed) return
    if (this.panPointerId === event.pointerId) {
      this.suppressedPointerIds.add(event.pointerId)
      this.panPointerId = null
      this.lastPanClient = null
    }
  }

  private handleWheel = (event: WheelEvent): void => {
    if (this.disposed) return
    event.preventDefault()
    const screen = this.clientToScreen(event.clientX, event.clientY)
    const delta = normalizeWheelDelta(event, this.viewportState)
    this.zoomAtScreenPoint(screen, wheelZoomFactor(delta))
  }

  private handleAuxClick = (event: MouseEvent): void => {
    if (event.button === 1) event.preventDefault()
  }

  private handleMouseDown = (event: MouseEvent): void => {
    if (event.button === 1) event.preventDefault()
  }

  private handlePointerEnter = (): void => {
    this.pointerInsideCanvas = true
  }

  private handlePointerLeave = (): void => {
    this.pointerInsideCanvas = false
  }
}
