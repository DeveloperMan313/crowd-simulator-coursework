import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Application } from 'pixi.js'
import type { Agent } from '@/models/group'
import type { SelectedAgentDetails } from '@/engine/core'
import type { MapCanvasLayerRenderContext } from '@/renderer/map-canvas'
import { CANVAS_TOKENS, type CanvasPalette } from '@/renderer/tokens'
import { normalizeSimulationSnapshot, type SimulationCanvasSnapshot } from './snapshot'
import { SimulationSceneLayer, type SimulationLayerData } from './simulation-layer'

interface MockCall {
  method: string
  args: unknown[]
}

const mockState = vi.hoisted(() => ({
  graphics: [] as MockCall[][],
  containers: [] as Array<{
    calls: MockCall[]
    position: unknown
    scale: unknown
    destroyed: boolean
  }>,
  particles: [] as Array<{
    texture: unknown
    anchorX: number
    anchorY: number
    scaleX: number
    scaleY: number
    x: number
    y: number
    alphaValue: number
    tintValue: number
    color: number
  }>,
  particleContainers: [] as Array<{
    texture: unknown
    particleChildren: unknown[]
    updates: number
    options: unknown
  }>,
  texts: [] as Array<{
    text: string
    style: { fill?: unknown; fontSize?: number }
    visible: boolean
    position: { set: (x: number, y: number) => void }
    scale: { set: (x: number, y: number) => void }
  }>,
  textures: [] as Array<{ width: number; destroyed: boolean }>,
}))

vi.mock('pixi.js', () => {
  class MockContainer {
    children: unknown[] = []
    parent: { removeChild(child: unknown): void } | null = null
    position = {
      x: 0,
      y: 0,
      set: vi.fn((x: number, y: number) => {
        this.position.x = x
        this.position.y = y
      }),
    }
    scale = {
      x: 1,
      y: 1,
      set: vi.fn((x: number, y: number) => {
        this.scale.x = x
        this.scale.y = y
      }),
    }
    calls: MockCall[] = []
    destroyed = false

    constructor() {
      mockState.containers.push(this as unknown as (typeof mockState.containers)[number])
    }

    addChild(...children: Array<{ parent?: unknown }>): unknown {
      for (const child of children) {
        child.parent = this
        this.children.push(child)
      }
      return children[0]
    }

    removeChild(child: unknown): void {
      this.children = this.children.filter((item) => item !== child)
    }

    destroy(): void {
      this.destroyed = true
    }
  }

  class MockGraphics extends MockContainer {
    constructor() {
      super()
      mockState.graphics.push(this.calls)
    }

    private record(method: string, args: unknown[]): this {
      this.calls.push({ method, args })
      return this
    }

    clear(): this {
      return this.record('clear', [])
    }
    circle(x: number, y: number, radius: number): this {
      return this.record('circle', [x, y, radius])
    }
    arc(
      x: number,
      y: number,
      radius: number,
      start: number,
      end: number,
    ): this {
      return this.record('arc', [x, y, radius, start, end])
    }
    moveTo(x: number, y: number): this {
      return this.record('moveTo', [x, y])
    }
    lineTo(x: number, y: number): this {
      return this.record('lineTo', [x, y])
    }
    stroke(style: unknown): this {
      return this.record('stroke', [style])
    }
    fill(style: unknown): this {
      return this.record('fill', [style])
    }
  }

  class MockParticle {
    texture: unknown
    anchorX = 0.5
    anchorY = 0.5
    scaleX = 1
    scaleY = 1
    x = 0
    y = 0
    alphaValue = 1
    tintValue = 0xffffff
    color = 0

    constructor(options: {
      texture: unknown
      anchorX?: number
      anchorY?: number
      scaleX?: number
      scaleY?: number
      x?: number
      y?: number
      alpha?: number
      tint?: number
    }) {
      this.texture = options.texture
      this.anchorX = options.anchorX ?? 0
      this.anchorY = options.anchorY ?? 0
      this.scaleX = options.scaleX ?? 1
      this.scaleY = options.scaleY ?? 1
      this.x = options.x ?? 0
      this.y = options.y ?? 0
      this.alpha = options.alpha ?? 1
      this.tint = options.tint ?? 0xffffff
      mockState.particles.push(this)
    }

    get alpha(): number {
      return this.alphaValue
    }
    set alpha(value: number) {
      this.alphaValue = value
      this.updateColor()
    }
    get tint(): number {
      return this.tintValue
    }
    set tint(value: number) {
      this.tintValue = value
      this.updateColor()
    }
    private updateColor(): void {
      this.color = ((this.alphaValue * 255) << 24) | this.tintValue
    }
  }

  class MockParticleContainer extends MockContainer {
    texture: unknown
    particleChildren: unknown[] = []
    updates = 0
    options: unknown

    constructor(options: { texture: unknown }) {
      super()
      this.options = options
      this.texture = options.texture
      mockState.particleContainers.push(
        this as unknown as (typeof mockState.particleContainers)[number],
      )
    }

    update(): void {
      this.updates += 1
    }
  }

  class MockText {
    text: string
    style: { fill?: unknown; fontSize?: number }
    visible = true
    position = {
      x: 0,
      y: 0,
      set: (x: number, y: number) => {
        this.position.x = x
        this.position.y = y
      },
    }
    scale = {
      x: 1,
      y: 1,
      set: (x: number, y: number) => {
        this.scale.x = x
        this.scale.y = y
      },
    }
    parent: unknown = null

    constructor(options: {
      text: string
      style?: { fill?: unknown; fontSize?: number }
    }) {
      this.text = options.text
      this.style = { ...(options.style ?? {}) }
      mockState.texts.push(
        this as unknown as (typeof mockState.texts)[number],
      )
    }

    destroy(): void {}
  }

  return {
    Container: MockContainer,
    Graphics: MockGraphics,
    Particle: MockParticle,
    ParticleContainer: MockParticleContainer,
    Text: MockText,
  }
})

function makePalette(): CanvasPalette {
  return Object.fromEntries(
    CANVAS_TOKENS.map((token) => [
      token,
      token === 'agent'
        ? { r: 0x22, g: 0x44, b: 0x66, a: 1 }
        : token === 'selection'
          ? { r: 0x11, g: 0x22, b: 0x33, a: 1 }
          : token === 'route'
            ? { r: 0x44, g: 0x55, b: 0x66, a: 1 }
            : token === 'speed'
              ? { r: 0x77, g: 0x11, b: 0x11, a: 1 }
              : { r: 0x88, g: 0x99, b: 0xaa, a: 1 },
    ]),
  ) as CanvasPalette
}

const agents: readonly Agent[] = [
  {
    id: 'a1',
    fullName: 'Первый',
    radiusM: 0.3,
    maxSpeedMps: 1.4,
    accelerationMps2: 1.5,
  },
  {
    id: 'a2',
    fullName: 'Второй',
    radiusM: 0.5,
    maxSpeedMps: 1.2,
    accelerationMps2: 1.5,
  },
]

function makeSnapshot(
  overrides: {
    x?: [number, number]
    y?: [number, number]
    active?: [number, number]
    occupancy?: number
    selectedAgent?: SelectedAgentDetails | null
  } = {},
): SimulationCanvasSnapshot {
  const [x0, x1] = overrides.x ?? [10, 20]
  const [y0, y1] = overrides.y ?? [30, 40]
  const [a0, a1] = overrides.active ?? [1, 0]
  return {
    protocolVersion: 1,
    kind: 'snapshot',
    runId: 'run-1',
    sequence: 1,
    status: 'paused',
    step: 1,
    modelTimeMs: 100,
    elapsedSeconds: 0.1,
    periodStartMs: 0,
    periodEndMs: 10000,
    seed: 1,
    speed: 1,
    count: 2,
    x: new Float64Array([x0, x1]),
    y: new Float64Array([y0, y1]),
    vx: new Float64Array([1, 0]),
    vy: new Float64Array([0, 0]),
    active: new Uint8Array([a0, a1]),
    goalPointIds: [null, null],
    points: [
      {
        pointId: 'room-1',
        name: 'Зал',
        position: { x: 15, y: 25 },
        capacity: 10,
        throughput: 1,
        occupancy: overrides.occupancy ?? 1,
        freeCapacity: 10 - (overrides.occupancy ?? 1),
        entryQueueLength: 0,
        exitQueueLength: 0,
      },
    ],
    unreachableCount: 0,
    unreachableAgentIds: [],
    unreachableGoalCount: 0,
    selectedAgent: overrides.selectedAgent ?? null,
    renderEnabled: true,
  }
}

function makeSelected(
  overrides: Partial<SelectedAgentDetails> = {},
): SelectedAgentDetails {
  return {
    agentId: 'a1',
    agentIndex: 0,
    groupId: 'g1',
    fullName: 'Первый',
    radiusM: 0.3,
    maxSpeedMps: 1.4,
    accelerationMps2: 1.5,
    phase: 'on-map',
    status: 'moving',
    position: { x: 10, y: 30 },
    velocity: { x: 2, y: 0 },
    speedMps: 2,
    goalPointId: 'room-1',
    targetRecordId: 'record-1',
    targetOccurrenceIndex: 0,
    insidePointId: null,
    exitRequested: false,
    anchorPointId: 'start',
    route: {
      goalPointId: 'room-1',
      status: 'ok',
      points: [
        { x: 10, y: 30 },
        { x: 15, y: 25 },
      ],
      lengthM: 7.07,
      direct: true,
      reason: null,
    },
    ...overrides,
  }
}

function makeContext(
  palette: CanvasPalette,
  camera = { center: { x: 12, y: 28 }, zoom: 10 },
): MapCanvasLayerRenderContext {
  return {
    camera,
    viewport: { cssWidth: 400, cssHeight: 300, dpr: 1 },
    palette,
    map: null,
    deltaSeconds: 0,
  }
}

function createLayer(initialData: SimulationLayerData) {
  const texture = {
    width: 64,
    destroyed: false,
    destroy: vi.fn(() => {
      texture.destroyed = true
    }),
  }
  const app = {
    renderer: {
      generateTexture: vi.fn(() => texture),
    },
  } as unknown as Application
  let data = initialData
  const layer = new SimulationSceneLayer(app, () => data)
  const setData = (next: SimulationLayerData) => {
    data = next
  }
  return {
    layer,
    app,
    setData,
    texture,
  }
}

beforeEach(() => {
  mockState.graphics.length = 0
  mockState.containers.length = 0
  mockState.particles.length = 0
  mockState.particleContainers.length = 0
  mockState.texts.length = 0
})

function graphicsCalls(): MockCall[] {
  return mockState.graphics.flat()
}

describe('слой визуализации SimulationSceneLayer', () => {
  it('рисует активных агентов кругами реального радиуса и переиспользует частицы', () => {
    const palette = makePalette()
    const snapshot = normalizeSimulationSnapshot(makeSnapshot())
    const harness = createLayer({
      frame: snapshot.frame,
      agents,
      selectedAgent: snapshot.selectedAgent,
    })
    harness.layer.render(makeContext(palette))

    expect(harness.app.renderer.generateTexture).toHaveBeenCalledTimes(1)
    expect(mockState.particles).toHaveLength(2)
    expect(mockState.particleContainers).toHaveLength(1)
    const [first, second] = mockState.particles
    expect(first!.scaleX).toBeCloseTo((0.3 * 2) / 64, 12)
    expect(second!.scaleX).toBeCloseTo((0.5 * 2) / 64, 12)
    expect(first!.anchorX).toBe(0.5)
    expect(first!.x).toBeCloseTo(10 - 12, 12)
    expect(first!.y).toBeCloseTo(30 - 28, 12)
    expect(first!.alphaValue).toBe(1)
    expect(first!.tintValue).toBe(0x224466)
    // Второй агент внутри помещения не активен — скрыт.
    expect(second!.alphaValue).toBe(0)
    expect(harness.layer.view.position.x).toBe(200)
    expect(harness.layer.view.position.y).toBe(150)
    expect(harness.layer.view.scale.x).toBe(10)

    const updateCalls = mockState.particleContainers[0]!.updates
    harness.setData({
      frame: normalizeSimulationSnapshot(
        makeSnapshot({ x: [11, 21], y: [31, 41], active: [1, 1] }),
      ).frame,
      agents,
      selectedAgent: null,
    })
    harness.layer.render(makeContext(palette))
    expect(mockState.particles).toHaveLength(2)
    expect(mockState.particles[0]!.x).toBeCloseTo(11 - 12, 12)
    expect(mockState.particles[1]!.alphaValue).toBe(1)
    expect(mockState.particles[1]!.x).toBeCloseTo(21 - 12, 12)
    // Позиции динамические: пересборка статического буфера не требуется.
    expect(mockState.particleContainers[0]!.updates).toBe(updateCalls)
  })

  it('рисует маршрут, вектор скорости, кольцо выбора и заполненность без лишних перерисовок', () => {
    const palette = makePalette()
    const selected = makeSelected()
    const snapshot = normalizeSimulationSnapshot(
      makeSnapshot({ selectedAgent: selected, occupancy: 3 }),
    )
    const harness = createLayer({
      frame: snapshot.frame,
      agents,
      selectedAgent: snapshot.selectedAgent,
    })
    harness.layer.render(makeContext(palette))
    const calls = graphicsCalls()

    // Кольцо заполненности: центр (15,25) − (12,28) = (3,-3), радиус 11/10.
    const occupancyCircle = calls.find(
      (call) =>
        call.method === 'circle' &&
        call.args[0] === 3 &&
        call.args[1] === -3 &&
        call.args[2] === 1.1,
    )
    expect(occupancyCircle).toBeDefined()
    const occupancyArc = calls.find((call) => call.method === 'arc')
    expect(occupancyArc).toBeDefined()
    expect(occupancyArc!.args.slice(0, 3)).toEqual([3, -3, 1.1])
    expect(mockState.texts).toHaveLength(1)
    expect(mockState.texts[0]!.text).toBe('3/10')

    // Полный маршрут: обе точки в локальных координатах.
    const routeStart = { x: 10 - 12, y: 30 - 28 }
    const routeEnd = { x: 15 - 12, y: 25 - 28 }
    expect(
      calls.some(
        (call) =>
          call.method === 'moveTo' &&
          call.args[0] === routeStart.x &&
          call.args[1] === routeStart.y,
      ),
    ).toBe(true)
    expect(
      calls.some(
        (call) =>
          call.method === 'lineTo' &&
          call.args[0] === routeEnd.x &&
          call.args[1] === routeEnd.y,
      ),
    ).toBe(true)

    // Вектор скорости: (10,30) + (2,0) − (12,28) = (0,2).
    expect(
      calls.some(
        (call) =>
          call.method === 'lineTo' && call.args[0] === 0 && call.args[1] === 2,
      ),
    ).toBe(true)

    // Маршрут и вектор используют цвета CSS-токенов, но разную толщину,
    // чтобы на совпадающем участке оба оставались различимы.
    const routeStroke = calls.find(
      (call) =>
        call.method === 'stroke' &&
        (call.args[0] as { color?: number }).color === 0x445566,
    )
    const velocityStroke = calls.find(
      (call) =>
        call.method === 'stroke' &&
        (call.args[0] as { color?: number }).color === 0x771111,
    )
    expect(routeStroke).toBeDefined()
    expect(velocityStroke).toBeDefined()
    expect((routeStroke!.args[0] as { width: number }).width).toBeGreaterThan(
      (velocityStroke!.args[0] as { width: number }).width,
    )
    expect((routeStroke!.args[0] as { width: number }).width).toBe(5 / 10)
    expect((velocityStroke!.args[0] as { width: number }).width).toBe(2.5 / 10)

    // Кольцо выбора: радиус 0.3 + 3px/zoom.
    expect(
      calls.some(
        (call) =>
          call.method === 'circle' &&
          call.args[0] === -2 &&
          call.args[1] === 2 &&
          Math.abs((call.args[2] as number) - (0.3 + 0.3)) < 1e-9,
      ),
    ).toBe(true)

    const clearCount = calls.filter((call) => call.method === 'clear').length
    harness.layer.render(makeContext(palette))
    expect(graphicsCalls().filter((call) => call.method === 'clear').length).toBe(
      clearCount,
    )

    harness.setData({
      frame: normalizeSimulationSnapshot(
        makeSnapshot({ occupancy: 6, selectedAgent: selected }),
      ).frame,
      agents,
      selectedAgent: selected,
    })
    harness.layer.render(makeContext(palette))
    expect(mockState.texts[0]!.text).toBe('6/10')
    expect(mockState.texts).toHaveLength(1)
  })

  it('подсвечивает выбранную точку карты кольцом выбора и сбрасывает его', () => {
    const palette = makePalette()
    const map = {
      id: 'map-1',
      name: 'Карта',
      bounds: { x: 0, y: 0, width: 20, height: 20 },
      obstacles: [],
      points: [
        {
          id: 'point-a',
          name: 'Точка A',
          position: { x: 10, y: 10 },
          room: { capacity: 10, throughput: 2 },
        },
      ],
    }
    const frame = normalizeSimulationSnapshot(makeSnapshot()).frame
    const harness = createLayer({
      frame,
      agents,
      selectedAgent: null,
      selectedPointId: 'point-a',
    })
    const context = {
      ...makeContext(palette, { center: { x: 12, y: 8 }, zoom: 10 }),
      map,
    }
    harness.layer.render(context)
    const calls = graphicsCalls()
    const selectionCall = calls.find(
      (call) =>
        call.method === 'circle' &&
        call.args[0] === 10 - 12 &&
        call.args[1] === 10 - 8 &&
        Math.abs((call.args[2] as number) - 1.6) < 1e-9,
    )
    expect(selectionCall).toBeDefined()
    const stroke = calls.find(
      (call) =>
        call.method === 'stroke' &&
        (call.args[0] as { color?: number }).color === 0x112233,
    )
    expect(stroke).toBeDefined()

    const beforeClear = graphicsCalls().filter((call) => call.method === 'clear').length
    harness.setData({
      frame,
      agents,
      selectedAgent: null,
      selectedPointId: null,
    })
    harness.layer.render(context)
    expect(
      graphicsCalls().filter((call) => call.method === 'clear').length,
    ).toBeGreaterThan(beforeClear)
  })

  it('освобождает ресурсы слоя при уничтожении', () => {
    const palette = makePalette()
    const snapshot = normalizeSimulationSnapshot(makeSnapshot())
    const harness = createLayer({
      frame: snapshot.frame,
      agents,
      selectedAgent: null,
    })
    harness.layer.render(makeContext(palette))
    const container = mockState.containers[0]
    harness.layer.destroy()
    expect(container?.destroyed).toBe(true)
    expect(harness.texture.destroyed).toBe(true)
    expect(harness.texture.destroy).toHaveBeenCalledTimes(1)
    // Повторный вызов безопасен и не освобождает ресурсы дважды.
    harness.layer.destroy()
    expect(harness.texture.destroy).toHaveBeenCalledTimes(1)
  })
})
