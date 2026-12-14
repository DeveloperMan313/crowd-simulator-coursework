import { afterEach, describe, expect, it, vi } from 'vitest'
import { CameraController, type CanvasToolHandlers } from './camera-controller'
import { screenToWorld, worldToScreen, type CameraState } from './camera'

const HOST_RECT = { left: 100, top: 50, width: 800, height: 600 }
const activeControllers: CameraController[] = []

function createHost(): HTMLDivElement {
  const host = document.createElement('div')
  host.tabIndex = 0
  host.getBoundingClientRect = () =>
    ({
      left: HOST_RECT.left,
      top: HOST_RECT.top,
      width: HOST_RECT.width,
      height: HOST_RECT.height,
      right: HOST_RECT.left + HOST_RECT.width,
      bottom: HOST_RECT.top + HOST_RECT.height,
      x: HOST_RECT.left,
      y: HOST_RECT.top,
      toJSON: () => ({}),
    }) as DOMRect
  document.body.appendChild(host)
  return host
}

function pointerEvent(
  type: string,
  options: {
    pointerId?: number
    button?: number
    buttons?: number
    clientX?: number
    clientY?: number
  } = {},
): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: options.pointerId ?? 1,
    pointerType: 'mouse',
    button: options.button ?? 0,
    buttons: options.buttons ?? 0,
    clientX: options.clientX ?? HOST_RECT.left,
    clientY: options.clientY ?? HOST_RECT.top,
  })
}

function keyEvent(
  type: 'keydown' | 'keyup',
  code: string,
  key = code,
  repeat = false,
): KeyboardEvent {
  return new KeyboardEvent(type, { code, key, repeat, bubbles: true, cancelable: true })
}

function createController(
  options: {
    camera?: CameraState
    toolHandlers?: CanvasToolHandlers
    keyboardPanSpeed?: number
  } = {},
) {
  const host = createHost()
  const controller = new CameraController({
    viewport: { cssWidth: 800, cssHeight: 600, dpr: 2 },
    keyboardPanSpeed: options.keyboardPanSpeed ?? 600,
    camera: options.camera,
    toolHandlers: options.toolHandlers,
  })
  controller.attach(host)
  activeControllers.push(controller)
  return { host, controller }
}

afterEach(() => {
  for (const controller of activeControllers.splice(0)) controller.dispose()
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  document.body.innerHTML = ''
})

describe('управление общей камерой', () => {
  it('перемещает камеру физическими клавишами WASD независимо от раскладки', () => {
    const { controller } = createController({ keyboardPanSpeed: 100 })
    const initial = controller.camera

    const directions: Array<[string, { x: number; y: number }]> = [
      ['KeyW', { x: 0, y: -50 }],
      ['KeyA', { x: -50, y: 0 }],
      ['KeyS', { x: 0, y: 50 }],
      ['KeyD', { x: 50, y: 0 }],
    ]

    for (const [code, delta] of directions) {
      controller.setCamera(initial)
      const down = keyEvent('keydown', code, 'ц')
      window.dispatchEvent(down)
      expect(down.defaultPrevented).toBe(true)
      controller.update(0.5)
      const moved = controller.camera
      expect(moved.center.x).toBeCloseTo(initial.center.x + delta.x, 9)
      expect(moved.center.y).toBeCloseTo(initial.center.y + delta.y, 9)
      window.dispatchEvent(keyEvent('keyup', code, 'ц'))
    }

    controller.setCamera(initial)
    controller.update(0.5)
    expect(controller.camera).toEqual(initial)
    controller.dispose()
  })

  it('поддерживает стрелки и нормирует диагональ', () => {
    const { controller } = createController({ keyboardPanSpeed: 100 })
    const initial = controller.camera

    window.dispatchEvent(keyEvent('keydown', 'ArrowRight'))
    window.dispatchEvent(keyEvent('keydown', 'ArrowDown'))
    controller.update(1)
    const moved = controller.camera
    expect(Math.hypot(moved.center.x, moved.center.y)).toBeCloseTo(100, 9)
    expect(moved.center.x).toBeCloseTo(moved.center.y, 9)

    window.dispatchEvent(keyEvent('keyup', 'ArrowRight'))
    window.dispatchEvent(keyEvent('keyup', 'ArrowDown'))
    controller.update(1)
    expect(controller.camera).toEqual(moved)

    controller.setCamera(initial)
    window.dispatchEvent(keyEvent('keydown', 'ArrowUp'))
    controller.update(0.5)
    expect(controller.camera.center.y).toBeCloseTo(-50, 9)
    window.dispatchEvent(keyEvent('keyup', 'ArrowUp'))
    controller.dispose()
  })

  it('не перехватывает ввод в поля и сбрасывает удержание при потере фокуса', () => {
    const { host, controller } = createController({ keyboardPanSpeed: 100 })
    const initial = controller.camera

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()

    const inputKey = keyEvent('keydown', 'KeyD')
    input.dispatchEvent(inputKey)
    expect(inputKey.defaultPrevented).toBe(false)
    controller.update(1)
    expect(controller.camera).toEqual(initial)

    // Даже если событие пришло на window, активное поле ввода блокирует камеру.
    const windowKey = keyEvent('keydown', 'KeyD')
    window.dispatchEvent(windowKey)
    expect(windowKey.defaultPrevented).toBe(false)
    controller.update(1)
    expect(controller.camera).toEqual(initial)

    host.focus()
    window.dispatchEvent(keyEvent('keydown', 'KeyD'))
    controller.update(0.5)
    expect(controller.camera.center.x).toBeGreaterThan(initial.center.x)

    window.dispatchEvent(new Event('blur'))
    const afterBlur = controller.camera
    controller.update(1)
    expect(controller.camera).toEqual(afterBlur)

    host.focus()
    window.dispatchEvent(keyEvent('keydown', 'KeyD'))
    input.focus()
    controller.update(1)
    expect(controller.camera).toEqual(afterBlur)

    const button = document.createElement('button')
    document.body.appendChild(button)
    host.focus()
    window.dispatchEvent(keyEvent('keydown', 'KeyD'))
    button.focus()
    controller.update(1)
    expect(controller.camera).toEqual(afterBlur)

    controller.dispose()
  })

  it('управляет камерой при наведении на canvas, даже если фокус остался на кнопке инструмента', () => {
    const { host, controller } = createController({ keyboardPanSpeed: 100 })
    const initial = controller.camera
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()

    window.dispatchEvent(keyEvent('keydown', 'KeyD'))
    controller.update(0.5)
    expect(controller.camera).toEqual(initial)

    host.dispatchEvent(new Event('pointerenter'))
    window.dispatchEvent(keyEvent('keydown', 'KeyD'))
    controller.update(0.5)
    window.dispatchEvent(keyEvent('keyup', 'KeyD'))
    expect(controller.camera.center.x).toBeCloseTo(initial.center.x + 50, 9)

    window.dispatchEvent(keyEvent('keydown', 'Space', ' '))
    host.dispatchEvent(pointerEvent('pointerdown', { pointerId: 11, button: 0, clientX: 300, clientY: 300 }))
    expect(controller.isPanning).toBe(true)
    host.dispatchEvent(pointerEvent('pointerup', { pointerId: 11, button: 0, clientX: 300, clientY: 300 }))
    window.dispatchEvent(keyEvent('keyup', 'Space', ' '))

    // После панорамы фокус ушёл на canvas; возвращаем его на кнопку и уводим курсор.
    button.focus()
    host.dispatchEvent(new Event('pointerleave'))
    const afterLeave = controller.camera
    window.dispatchEvent(keyEvent('keydown', 'KeyW'))
    controller.update(0.5)
    expect(controller.camera).toEqual(afterLeave)
    controller.dispose()
  })

  it('перехватывает Space, зажатый над кнопкой инструмента до наведения на canvas', () => {
    const tool = {
      onPointerDown: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerUp: vi.fn(),
      onPointerCancel: vi.fn(),
    }
    const { host, controller } = createController({ toolHandlers: tool })
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()

    const before = controller.camera
    const spaceDown = keyEvent('keydown', 'Space', ' ')
    window.dispatchEvent(spaceDown)
    // Пока canvas не участвует в жесте, обычная активация кнопки не подавляется.
    expect(spaceDown.defaultPrevented).toBe(false)

    host.dispatchEvent(new Event('pointerenter'))
    const pointerDown = pointerEvent('pointerdown', {
      pointerId: 21,
      button: 0,
      buttons: 1,
      clientX: 300,
      clientY: 250,
    })
    host.dispatchEvent(pointerDown)
    expect(pointerDown.defaultPrevented).toBe(true)
    expect(controller.isPanning).toBe(true)
    expect(tool.onPointerDown).not.toHaveBeenCalled()

    host.dispatchEvent(
      pointerEvent('pointermove', { pointerId: 21, buttons: 1, clientX: 360, clientY: 290 }),
    )
    host.dispatchEvent(
      pointerEvent('pointerup', { pointerId: 21, button: 0, buttons: 0, clientX: 360, clientY: 290 }),
    )
    const spaceUp = keyEvent('keyup', 'Space', ' ')
    window.dispatchEvent(spaceUp)

    expect(spaceUp.defaultPrevented).toBe(true)
    expect(tool.onPointerMove).not.toHaveBeenCalled()
    expect(tool.onPointerUp).not.toHaveBeenCalled()
    expect(controller.camera.center.x).toBeCloseTo(before.center.x - 60 / before.zoom, 9)
    expect(controller.camera.center.y).toBeCloseTo(before.center.y - 40 / before.zoom, 9)
    expect(document.activeElement).toBe(host)
    controller.dispose()
  })

  it('сохраняет клавиатурную активацию внешней кнопки и ввод Space в поле', () => {
    const tool = { onPointerDown: vi.fn() }
    const { host, controller } = createController({ toolHandlers: tool })
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()

    const buttonSpaceDown = keyEvent('keydown', 'Space', ' ')
    const buttonSpaceUp = keyEvent('keyup', 'Space', ' ')
    window.dispatchEvent(buttonSpaceDown)
    window.dispatchEvent(buttonSpaceUp)
    expect(buttonSpaceDown.defaultPrevented).toBe(false)
    expect(buttonSpaceUp.defaultPrevented).toBe(false)
    expect(controller.isPanning).toBe(false)
    expect(tool.onPointerDown).not.toHaveBeenCalled()

    // Наведение без начала панорамы не должно отменять обычное действие кнопки.
    const pendingDown = keyEvent('keydown', 'Space', ' ')
    window.dispatchEvent(pendingDown)
    host.dispatchEvent(new Event('pointerenter'))
    const pendingUp = keyEvent('keyup', 'Space', ' ')
    window.dispatchEvent(pendingUp)
    expect(pendingDown.defaultPrevented).toBe(false)
    expect(pendingUp.defaultPrevented).toBe(false)
    host.dispatchEvent(new Event('pointerleave'))

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    host.dispatchEvent(new Event('pointerenter'))
    const inputDown = keyEvent('keydown', 'Space', ' ')
    const inputUp = keyEvent('keyup', 'Space', ' ')
    input.dispatchEvent(inputDown)
    input.dispatchEvent(inputUp)
    expect(inputDown.defaultPrevented).toBe(false)
    expect(inputUp.defaultPrevented).toBe(false)

    host.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 31, button: 0, clientX: 300, clientY: 250 }),
    )
    expect(controller.isPanning).toBe(false)
    expect(tool.onPointerDown).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('после чекбокса перехватывает Space+ЛКМ и пускает WASD/стрелки при наведении на canvas', () => {
    const tool = {
      onPointerDown: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerUp: vi.fn(),
    }
    const { host, controller } = createController({ toolHandlers: tool, keyboardPanSpeed: 100 })
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    document.body.appendChild(checkbox)
    checkbox.focus()

    const initial = controller.camera
    // Вне canvas клавиши не захватываются и не отменяют нативное поведение.
    const outsideSpaceDown = keyEvent('keydown', 'Space', ' ')
    checkbox.dispatchEvent(outsideSpaceDown)
    expect(outsideSpaceDown.defaultPrevented).toBe(false)
    const outsideSpaceUp = keyEvent('keyup', 'Space', ' ')
    checkbox.dispatchEvent(outsideSpaceUp)
    expect(outsideSpaceUp.defaultPrevented).toBe(false)
    const outsideArrow = keyEvent('keydown', 'ArrowRight')
    checkbox.dispatchEvent(outsideArrow)
    expect(outsideArrow.defaultPrevented).toBe(false)
    controller.update(0.5)
    expect(controller.camera).toEqual(initial)

    host.dispatchEvent(new Event('pointerenter'))
    const arrowDown = keyEvent('keydown', 'ArrowDown')
    checkbox.dispatchEvent(arrowDown)
    expect(arrowDown.defaultPrevented).toBe(true)
    controller.update(0.5)
    expect(controller.camera.center.y).toBeCloseTo(initial.center.y + 50, 9)
    checkbox.dispatchEvent(keyEvent('keyup', 'ArrowDown'))
    const wasdDown = keyEvent('keydown', 'KeyD')
    checkbox.dispatchEvent(wasdDown)
    controller.update(0.5)
    checkbox.dispatchEvent(keyEvent('keyup', 'KeyD'))
    expect(controller.camera.center.x).toBeCloseTo(initial.center.x + 50, 9)

    const beforePan = controller.camera
    const spaceDown = keyEvent('keydown', 'Space', ' ')
    checkbox.dispatchEvent(spaceDown)
    expect(spaceDown.defaultPrevented).toBe(false)
    const pointerDown = pointerEvent('pointerdown', {
      pointerId: 51,
      button: 0,
      buttons: 1,
      clientX: 300,
      clientY: 250,
    })
    host.dispatchEvent(pointerDown)
    expect(pointerDown.defaultPrevented).toBe(true)
    expect(controller.isPanning).toBe(true)
    expect(tool.onPointerDown).not.toHaveBeenCalled()

    host.dispatchEvent(
      pointerEvent('pointermove', { pointerId: 51, buttons: 1, clientX: 355, clientY: 280 }),
    )
    host.dispatchEvent(
      pointerEvent('pointerup', { pointerId: 51, button: 0, buttons: 0, clientX: 355, clientY: 280 }),
    )
    const spaceUp = keyEvent('keyup', 'Space', ' ')
    checkbox.dispatchEvent(spaceUp)

    expect(spaceUp.defaultPrevented).toBe(true)
    expect(checkbox.checked).toBe(false)
    expect(tool.onPointerMove).not.toHaveBeenCalled()
    expect(tool.onPointerUp).not.toHaveBeenCalled()
    expect(controller.camera.center.x).toBeCloseTo(beforePan.center.x - 55 / beforePan.zoom, 9)
    expect(controller.camera.center.y).toBeCloseTo(beforePan.center.y - 30 / beforePan.zoom, 9)
    expect(document.activeElement).toBe(host)
    controller.dispose()
  })

  it('не подавляет одиночный Space фокусного чекбокса при курсоре над canvas', () => {
    const tool = { onPointerDown: vi.fn() }
    const { host, controller } = createController({ toolHandlers: tool })
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    document.body.appendChild(checkbox)
    checkbox.focus()
    host.dispatchEvent(new Event('pointerenter'))

    const down = keyEvent('keydown', 'Space', ' ')
    checkbox.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)

    const repeat = keyEvent('keydown', 'Space', ' ', true)
    checkbox.dispatchEvent(repeat)
    expect(repeat.defaultPrevented).toBe(false)

    const up = keyEvent('keyup', 'Space', ' ')
    checkbox.dispatchEvent(up)
    expect(up.defaultPrevented).toBe(false)
    expect(controller.isPanning).toBe(false)
    expect(tool.onPointerDown).not.toHaveBeenCalled()
    expect(controller.camera).toEqual({ center: { x: 0, y: 0 }, zoom: 1 })
    controller.dispose()
  })

  it('сохраняет Space при пересечении границы canvas без ЛКМ и autorepeat', () => {
    const tool = { onPointerDown: vi.fn() }
    const { host, controller } = createController({ toolHandlers: tool })
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    document.body.appendChild(checkbox)
    checkbox.focus()

    const down = keyEvent('keydown', 'Space', ' ')
    checkbox.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)

    host.dispatchEvent(new Event('pointerenter'))
    const repeat = keyEvent('keydown', 'Space', ' ', true)
    checkbox.dispatchEvent(repeat)
    expect(repeat.defaultPrevented).toBe(false)
    host.dispatchEvent(new Event('pointerleave'))

    const up = keyEvent('keyup', 'Space', ' ')
    checkbox.dispatchEvent(up)
    expect(up.defaultPrevented).toBe(false)
    expect(controller.isPanning).toBe(false)
    expect(tool.onPointerDown).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('не подавляет одиночный Space обычной кнопки при курсоре над canvas', () => {
    const tool = { onPointerDown: vi.fn() }
    const { host, controller } = createController({ toolHandlers: tool })
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()
    host.dispatchEvent(new Event('pointerenter'))

    const down = keyEvent('keydown', 'Space', ' ')
    const up = keyEvent('keyup', 'Space', ' ')
    button.dispatchEvent(down)
    button.dispatchEvent(up)
    expect(down.defaultPrevented).toBe(false)
    expect(up.defaultPrevented).toBe(false)
    expect(controller.isPanning).toBe(false)
    expect(tool.onPointerDown).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('не ломает нативную активацию чекбокса и оставляет текстовые поля защищёнными', () => {
    const tool = { onPointerDown: vi.fn() }
    const { host, controller } = createController({ toolHandlers: tool, keyboardPanSpeed: 100 })
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    document.body.appendChild(checkbox)
    checkbox.focus()

    const checkboxDown = keyEvent('keydown', 'Space', ' ')
    const checkboxUp = keyEvent('keyup', 'Space', ' ')
    checkbox.dispatchEvent(checkboxDown)
    checkbox.dispatchEvent(checkboxUp)
    expect(checkboxDown.defaultPrevented).toBe(false)
    expect(checkboxUp.defaultPrevented).toBe(false)
    expect(controller.isPanning).toBe(false)
    expect(tool.onPointerDown).not.toHaveBeenCalled()

    // Пробел на чекбоксе до входа курсора на canvas остаётся нативным,
    // даже если курсор затем наведён без начала панорамы.
    const pendingDown = keyEvent('keydown', 'Space', ' ')
    checkbox.dispatchEvent(pendingDown)
    host.dispatchEvent(new Event('pointerenter'))
    const pendingUp = keyEvent('keyup', 'Space', ' ')
    checkbox.dispatchEvent(pendingUp)
    expect(pendingDown.defaultPrevented).toBe(false)
    expect(pendingUp.defaultPrevented).toBe(false)
    host.dispatchEvent(new Event('pointerleave'))

    const textControls: Array<HTMLInputElement | HTMLTextAreaElement> = []
    for (const type of ['text', 'number', 'search']) {
      const input = document.createElement('input')
      input.type = type
      document.body.appendChild(input)
      textControls.push(input)
    }
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textControls.push(textarea)

    const before = controller.camera
    for (const control of textControls) {
      control.focus()
      host.dispatchEvent(new Event('pointerenter'))
      for (const [code, key] of [
        ['KeyD', 'd'],
        ['Space', ' '],
        ['ArrowLeft', 'ArrowLeft'],
      ] as const) {
        const down = keyEvent('keydown', code, key)
        const up = keyEvent('keyup', code, key)
        control.dispatchEvent(down)
        control.dispatchEvent(up)
        expect(down.defaultPrevented, `${control.tagName}:${code}`).toBe(false)
        expect(up.defaultPrevented, `${control.tagName}:${code}`).toBe(false)
      }
      controller.update(0.5)
      host.dispatchEvent(new Event('pointerleave'))
    }
    expect(controller.camera).toEqual(before)
    controller.dispose()
  })

  it('сбрасывает зажатый над кнопкой Space при потере фокуса до входа на canvas', () => {
    const tool = { onPointerDown: vi.fn() }
    const { host, controller } = createController({ toolHandlers: tool })
    const button = document.createElement('button')
    document.body.appendChild(button)
    button.focus()

    window.dispatchEvent(keyEvent('keydown', 'Space', ' '))
    window.dispatchEvent(new Event('blur'))
    host.dispatchEvent(new Event('pointerenter'))
    host.dispatchEvent(
      pointerEvent('pointerdown', { pointerId: 41, button: 0, clientX: 300, clientY: 250 }),
    )
    expect(controller.isPanning).toBe(false)
    expect(tool.onPointerDown).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('сбрасывает удержание клавиш при скрытии вкладки', () => {
    const { host, controller } = createController({ keyboardPanSpeed: 100 })
    host.focus()
    window.dispatchEvent(keyEvent('keydown', 'KeyW'))
    const visibilityState = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    })

    document.dispatchEvent(new Event('visibilitychange'))
    const afterHidden = controller.camera
    controller.update(1)
    expect(controller.camera).toEqual(afterHidden)

    if (visibilityState) {
      Object.defineProperty(document, 'visibilityState', visibilityState)
    }
    controller.dispose()
  })

  it('масштабирует колесом к курсору с учётом смещения canvas', () => {
    const { host, controller } = createController()
    const screenPoint = { x: 620, y: 140 }
    const worldBefore = screenToWorld(screenPoint, controller.camera, controller.viewport)

    const wheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -180,
      deltaMode: 0,
      clientX: HOST_RECT.left + screenPoint.x,
      clientY: HOST_RECT.top + screenPoint.y,
    })
    host.dispatchEvent(wheel)

    expect(wheel.defaultPrevented).toBe(true)
    const zoomed = controller.camera
    expect(zoomed.zoom).toBeGreaterThan(1)
    const worldAfter = screenToWorld(screenPoint, zoomed, controller.viewport)
    expect(worldAfter.x).toBeCloseTo(worldBefore.x, 9)
    expect(worldAfter.y).toBeCloseTo(worldBefore.y, 9)
    expect(screenToWorld(screenPoint, zoomed, controller.viewport).x).toBeCloseTo(worldBefore.x, 9)
    expect(worldToScreen(worldBefore, zoomed, controller.viewport).x).toBeCloseTo(screenPoint.x, 9)
    controller.dispose()
  })

  it('панорамирует через Space+ЛКМ и не передаёт жест инструменту', () => {
    const tool = {
      onPointerDown: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerUp: vi.fn(),
      onPointerCancel: vi.fn(),
    }
    const { host, controller } = createController({ toolHandlers: tool })
    const before = controller.camera

    window.dispatchEvent(keyEvent('keydown', 'Space', ' '))
    const down = pointerEvent('pointerdown', {
      pointerId: 7,
      button: 0,
      clientX: 300,
      clientY: 250,
    })
    host.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    expect(controller.isPanning).toBe(true)
    expect(tool.onPointerDown).not.toHaveBeenCalled()

    host.dispatchEvent(
      pointerEvent('pointermove', { pointerId: 7, buttons: 1, clientX: 360, clientY: 290 }),
    )
    expect(tool.onPointerMove).not.toHaveBeenCalled()
    expect(controller.camera.center.x).toBeCloseTo(before.center.x - 60 / before.zoom, 9)
    expect(controller.camera.center.y).toBeCloseTo(before.center.y - 40 / before.zoom, 9)

    // Отпускание Space во время перетаскивания не превращает жест в инструмент.
    window.dispatchEvent(keyEvent('keyup', 'Space', ' '))
    host.dispatchEvent(
      pointerEvent('pointerup', { pointerId: 7, button: 0, clientX: 360, clientY: 290 }),
    )
    expect(controller.isPanning).toBe(false)
    expect(tool.onPointerUp).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('панорамирует средней кнопкой и блокирует её системное действие', () => {
    const tool = {
      onPointerDown: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerUp: vi.fn(),
    }
    const { host, controller } = createController({ toolHandlers: tool })
    const before = controller.camera

    const down = pointerEvent('pointerdown', {
      pointerId: 3,
      button: 1,
      buttons: 4,
      clientX: 400,
      clientY: 300,
    })
    host.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    host.dispatchEvent(
      pointerEvent('pointermove', { pointerId: 3, button: 1, buttons: 4, clientX: 350, clientY: 280 }),
    )
    host.dispatchEvent(
      pointerEvent('pointerup', { pointerId: 3, button: 1, buttons: 0, clientX: 350, clientY: 280 }),
    )

    expect(tool.onPointerDown).not.toHaveBeenCalled()
    expect(tool.onPointerMove).not.toHaveBeenCalled()
    expect(tool.onPointerUp).not.toHaveBeenCalled()
    expect(controller.camera.center.x).toBeCloseTo(before.center.x + 50 / before.zoom, 9)
    expect(controller.camera.center.y).toBeCloseTo(before.center.y + 20 / before.zoom, 9)

    const auxclick = new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true })
    host.dispatchEvent(auxclick)
    expect(auxclick.defaultPrevented).toBe(true)
    const mousedown = new MouseEvent('mousedown', { button: 1, bubbles: true, cancelable: true })
    host.dispatchEvent(mousedown)
    expect(mousedown.defaultPrevented).toBe(true)
    controller.dispose()
  })

  it('передаёт инструменту обычные события с общими координатами screen и world', () => {
    const tool = {
      onPointerDown: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerUp: vi.fn(),
    }
    const { host, controller } = createController({
      camera: { center: { x: 20, y: 30 }, zoom: 4 },
      toolHandlers: tool,
    })

    host.dispatchEvent(
      pointerEvent('pointerdown', {
        pointerId: 5,
        button: 0,
        buttons: 1,
        clientX: HOST_RECT.left + 250,
        clientY: HOST_RECT.top + 150,
      }),
    )
    host.dispatchEvent(
      pointerEvent('pointermove', {
        pointerId: 5,
        buttons: 1,
        clientX: HOST_RECT.left + 260,
        clientY: HOST_RECT.top + 160,
      }),
    )
    host.dispatchEvent(
      pointerEvent('pointerup', {
        pointerId: 5,
        button: 0,
        buttons: 0,
        clientX: HOST_RECT.left + 260,
        clientY: HOST_RECT.top + 160,
      }),
    )

    expect(tool.onPointerDown).toHaveBeenCalledTimes(1)
    expect(tool.onPointerMove).toHaveBeenCalledTimes(1)
    expect(tool.onPointerUp).toHaveBeenCalledTimes(1)
    const down = tool.onPointerDown.mock.calls[0]![0]
    expect(down.screen).toEqual({ x: 250, y: 150 })
    expect(down.world.x).toBeCloseTo(20 + (250 - 400) / 4, 9)
    expect(down.world.y).toBeCloseTo(30 + (150 - 300) / 4, 9)
    expect(down.originalEvent).toBeInstanceOf(PointerEvent)
    controller.dispose()
  })

  it('прерывает панораму при потере фокуса и игнорирует оставшиеся события указателя', () => {
    const tool = {
      onPointerDown: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerUp: vi.fn(),
      onPointerCancel: vi.fn(),
    }
    const { host, controller } = createController({ toolHandlers: tool })

    host.dispatchEvent(pointerEvent('pointerdown', { pointerId: 9, button: 1, clientX: 300, clientY: 300 }))
    expect(controller.isPanning).toBe(true)
    window.dispatchEvent(new Event('blur'))
    expect(controller.isPanning).toBe(false)
    const afterBlur = controller.camera

    host.dispatchEvent(pointerEvent('pointermove', { pointerId: 9, buttons: 4, clientX: 360, clientY: 340 }))
    host.dispatchEvent(pointerEvent('pointerup', { pointerId: 9, button: 1, clientX: 360, clientY: 340 }))
    expect(controller.camera).toEqual(afterBlur)
    expect(tool.onPointerMove).not.toHaveBeenCalled()
    expect(tool.onPointerUp).not.toHaveBeenCalled()

    // Следующий обычный жест снова работает.
    host.dispatchEvent(pointerEvent('pointerdown', { pointerId: 9, button: 0, clientX: 200, clientY: 200 }))
    expect(tool.onPointerDown).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('завершает панораму по pointercancel и lostpointercapture', () => {
    const { host, controller } = createController()

    host.dispatchEvent(pointerEvent('pointerdown', { pointerId: 2, button: 1, clientX: 400, clientY: 300 }))
    host.dispatchEvent(pointerEvent('pointercancel', { pointerId: 2 }))
    expect(controller.isPanning).toBe(false)

    host.dispatchEvent(pointerEvent('pointerdown', { pointerId: 4, button: 1, clientX: 400, clientY: 300 }))
    host.dispatchEvent(pointerEvent('lostpointercapture', { pointerId: 4 }))
    expect(controller.isPanning).toBe(false)
    controller.dispose()
  })

  it('сохраняет камеру при ресайзе, обновляет DPR и кадрирует карту только при первом размере', () => {
    const host = createHost()
    const controller = new CameraController()
    activeControllers.push(controller)
    controller.attach(host)
    controller.setContentBounds({ x: 0, y: 0, width: 100, height: 50 })

    // Пока размер холста нулевой, кадрирование отложено.
    expect(controller.camera.zoom).toBe(1)
    controller.setViewport(800, 600, 1)
    const fitted = controller.camera
    expect(fitted.center).toEqual({ x: 50, y: 25 })
    expect(fitted.zoom).toBeGreaterThan(1)

    controller.setViewport(400, 800, 2)
    expect(controller.camera).toEqual(fitted)
    expect(controller.viewport).toEqual({ cssWidth: 400, cssHeight: 800, dpr: 2 })

    const point = { x: 12.5, y: 37.5 }
    const screen = worldToScreen(point, controller.camera, controller.viewport)
    const back = screenToWorld(screen, controller.camera, controller.viewport)
    expect(back.x).toBeCloseTo(point.x, 9)
    expect(back.y).toBeCloseTo(point.y, 9)
    const device = controller.worldToDevicePixel(point)
    expect(device.x).toBeCloseTo(screen.x * 2, 9)
    expect(controller.devicePixelToWorld(device).x).toBeCloseTo(point.x, 9)

    controller.setContentBounds({ x: 0, y: 0, width: 200, height: 100 })
    expect(controller.camera.center).toEqual({ x: 100, y: 50 })
    controller.dispose()
  })

  it('освобождает слушатели при размонтировании', () => {
    const tool = { onPointerDown: vi.fn() }
    const { host, controller } = createController({ toolHandlers: tool })
    const before = controller.camera

    host.focus()
    window.dispatchEvent(keyEvent('keydown', 'KeyD'))
    controller.dispose()
    expect(controller.isDisposed).toBe(true)

    window.dispatchEvent(keyEvent('keydown', 'KeyD'))
    controller.update(1)
    host.dispatchEvent(pointerEvent('pointerdown', { button: 0 }))
    host.dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100 }),
    )
    expect(controller.camera).toEqual(before)
    expect(tool.onPointerDown).not.toHaveBeenCalled()
  })
})
