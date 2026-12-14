import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@/models/group'
import type { SelectedAgentDetails } from '@/engine/core'
import type { FlowFieldView } from '@/engine/flow-field-view'
import type { SnapshotMessage, SimulationControllerSnapshotView } from '@/engine/worker'
import type { CanvasPointerEvent } from '@/renderer/camera-controller'
import { screenToWorld, worldToScreen } from '@/renderer/camera'
import { parseLocalDateTime } from '@/models/time'
import { makeMap, makeRecord, makeSchedule } from '@/test/fixtures'
import { SimulationCanvas } from './simulation-canvas'

const canvasMock = vi.hoisted(() => ({
  props: null as null | {
    toolHandlers?: {
      onPointerDown?: (event: CanvasPointerEvent) => void
    }
  },
}))

vi.mock('@/renderer/map-canvas', () => ({
  MapCanvas: (props: typeof canvasMock.props) => {
    canvasMock.props = props
    return null
  },
}))

afterEach(() => {
  cleanup()
  canvasMock.props = null
})

const agents: readonly Agent[] = [
  {
    id: 'agent-1',
    fullName: 'Иванов Иван Иванович',
    radiusM: 0.25,
    maxSpeedMps: 1.4,
    accelerationMps2: 1.5,
  },
  {
    id: 'agent-2',
    fullName: 'Петров Пётр Петрович',
    radiusM: 0.3,
    maxSpeedMps: 1.6,
    accelerationMps2: 1.7,
  },
]

function makeSnapshot(
  selectedAgent: SelectedAgentDetails | null,
  overrides: Partial<SnapshotMessage> = {},
): SnapshotMessage {
  return {
    protocolVersion: 1,
    kind: 'snapshot',
    runId: 'run-1',
    sequence: 1,
    status: 'paused',
    step: 3,
    modelTimeMs: 100,
    elapsedSeconds: 0.1,
    periodStartMs: parseLocalDateTime('2026-05-01T08:00'),
    periodEndMs: parseLocalDateTime('2026-05-02T12:00'),
    seed: 1,
    speed: 1,
    count: 2,
    x: new Float64Array([10, 20]),
    y: new Float64Array([10, 20]),
    vx: new Float64Array([1, 0]),
    vy: new Float64Array([0, 0]),
    active: new Uint8Array([1, 1]),
    goalPointIds: ['point-room', null],
    points: [
      {
        pointId: 'point-room',
        name: 'Зал',
        position: { x: 20, y: 20 },
        capacity: 120,
        throughput: 1.5,
        occupancy: 1,
        freeCapacity: 119,
        entryQueueLength: 0,
        exitQueueLength: 0,
      },
    ],
    unreachableCount: 0,
    unreachableAgentIds: [],
    unreachableGoalCount: 0,
    selectedAgent,
    renderEnabled: true,
    ...overrides,
  }
}

function makeSelected(
  overrides: Partial<SelectedAgentDetails> = {},
): SelectedAgentDetails {
  return {
    agentId: 'agent-1',
    agentIndex: 0,
    groupId: 'group-1',
    fullName: 'Иванов Иван Иванович',
    radiusM: 0.25,
    maxSpeedMps: 1.4,
    accelerationMps2: 1.5,
    phase: 'on-map',
    status: 'moving',
    position: { x: 10, y: 10 },
    velocity: { x: 1, y: 0 },
    speedMps: 1,
    goalPointId: 'point-room',
    targetRecordId: 'record-1',
    targetOccurrenceIndex: 0,
    insidePointId: null,
    exitRequested: false,
    anchorPointId: 'point-start',
    route: {
      goalPointId: 'point-room',
      status: 'ok',
      points: [
        { x: 10, y: 10 },
        { x: 20, y: 20 },
      ],
      lengthM: 14.14,
      direct: true,
      reason: null,
    },
    ...overrides,
  }
}

function makeScheduled() {
  return makeSchedule({
    records: [
      makeRecord({
        id: 'record-1',
        destinationPointId: 'point-room',
        interval: { start: '09:00', end: '10:00' },
        rule: { kind: 'date', date: '2026-05-01' },
      }),
      makeRecord({
        id: 'record-2',
        destinationPointId: 'point-start',
        interval: { start: '10:00', end: '11:00' },
        rule: { kind: 'daily' },
      }),
    ],
  })
}

describe('SimulationCanvas: панель выбранного агента', () => {
  it('показывает параметры и текущую запись расписания и обновляет их при смене записи', () => {
    const map = makeMap()
    const schedule = makeScheduled()
    const firstSnapshot = makeSnapshot(makeSelected())
    const view: SimulationControllerSnapshotView = {
      snapshot: firstSnapshot,
      selectedAgent: firstSnapshot.selectedAgent,
    }
    const { rerender } = render(
      <SimulationCanvas
        map={map}
        snapshot={view}
        agents={agents}
        schedule={schedule}
        onSelectAgent={vi.fn()}
      />,
    )

    const info = screen.getByTestId('simulation-agent-info')
    expect(info).toHaveAttribute('data-agent-id', 'agent-1')
    expect(info).toHaveAttribute('data-record-id', 'record-1')
    expect(screen.getByTestId('selected-agent-name')).toHaveTextContent(
      'Иванов Иван Иванович',
    )
    expect(info).toHaveTextContent('group-1')
    expect(info).toHaveTextContent('0.250 м')
    expect(info).toHaveTextContent('1.40 м/с')
    expect(info).toHaveTextContent('record-1')
    expect(info).toHaveTextContent('Зал (point-room)')
    expect(info).toHaveTextContent('09:00–10:00')
    expect(info).toHaveTextContent('дата 2026-05-01')
    expect(info).toHaveTextContent('2 точек')
    expect(info).toHaveTextContent('1.00 м/с')

    const nextSelected = makeSelected({
      targetRecordId: 'record-2',
      targetOccurrenceIndex: 1,
      goalPointId: 'point-start',
      velocity: { x: 0, y: 2 },
      speedMps: 2,
      position: { x: 11, y: 12 },
      route: {
        goalPointId: 'point-start',
        status: 'ok',
        points: [
          { x: 11, y: 12 },
          { x: 5, y: 5 },
        ],
        lengthM: 9.22,
        direct: true,
        reason: null,
      },
    })
    const nextSnapshot = makeSnapshot(nextSelected, { sequence: 2 })
    rerender(
      <SimulationCanvas
        map={map}
        snapshot={nextSnapshot}
        agents={agents}
        schedule={schedule}
        onSelectAgent={vi.fn()}
      />,
    )

    const updated = screen.getByTestId('simulation-agent-info')
    expect(updated).toHaveAttribute('data-record-id', 'record-2')
    expect(updated).toHaveAttribute('data-speed', '2.0000')
    expect(updated).toHaveTextContent('record-2')
    expect(updated).toHaveTextContent('Вход (point-start)')
    expect(updated).toHaveTextContent('10:00–11:00')
    expect(updated).toHaveTextContent('ежедневно')
    expect(updated).toHaveTextContent('Интервал №2')
  })

  it('сохраняет ID и интервал записи при входе в помещение и обновляет при следующей', () => {
    const map = makeMap()
    const schedule = makeScheduled()
    const firstSnapshot = makeSnapshot(makeSelected())
    const { rerender } = render(
      <SimulationCanvas
        map={map}
        snapshot={firstSnapshot}
        agents={agents}
        schedule={schedule}
        onSelectAgent={vi.fn()}
      />,
    )
    expect(screen.getByTestId('simulation-agent-info')).toHaveAttribute(
      'data-record-id',
      'record-1',
    )

    const inside = makeSelected({
      phase: 'inside',
      status: 'inside',
      targetRecordId: null,
      targetOccurrenceIndex: null,
      goalPointId: null,
      insidePointId: 'point-room',
      velocity: { x: 0, y: 0 },
      speedMps: 0,
      route: null,
    })
    rerender(
      <SimulationCanvas
        map={map}
        snapshot={makeSnapshot(inside, { sequence: 2 })}
        agents={agents}
        schedule={schedule}
        onSelectAgent={vi.fn()}
      />,
    )
    const insideInfo = screen.getByTestId('simulation-agent-info')
    expect(insideInfo).toHaveAttribute('data-record-id', 'record-1')
    expect(insideInfo).toHaveTextContent('record-1')
    expect(insideInfo).toHaveTextContent('09:00–10:00')
    expect(insideInfo).toHaveTextContent('Зал (point-room)')
    expect(insideInfo).toHaveTextContent(
      'Агент в помещении: Зал (point-room)',
    )

    const next = makeSelected({
      targetRecordId: 'record-2',
      targetOccurrenceIndex: 1,
      goalPointId: 'point-start',
    })
    rerender(
      <SimulationCanvas
        map={map}
        snapshot={makeSnapshot(next, { sequence: 3 })}
        agents={agents}
        schedule={schedule}
        onSelectAgent={vi.fn()}
      />,
    )
    const nextInfo = screen.getByTestId('simulation-agent-info')
    expect(nextInfo).toHaveAttribute('data-record-id', 'record-2')
    expect(nextInfo).toHaveTextContent('10:00–11:00')
    expect(nextInfo).not.toHaveTextContent('09:00–10:00')
  })

  it('находит запись при выборе по снимку внутри помещения без истории UI', () => {
    const map = makeMap()
    const schedule = makeScheduled()
    const inside = makeSelected({
      phase: 'inside',
      status: 'inside',
      targetRecordId: null,
      targetOccurrenceIndex: null,
      goalPointId: 'point-room',
      insidePointId: 'point-room',
      velocity: { x: 0, y: 0 },
      speedMps: 0,
      route: null,
    })
    render(
      <SimulationCanvas
        map={map}
        snapshot={makeSnapshot(inside)}
        agents={agents}
        schedule={schedule}
        onSelectAgent={vi.fn()}
      />,
    )
    const info = screen.getByTestId('simulation-agent-info')
    expect(info).toHaveAttribute('data-record-id', 'record-1')
    expect(info).toHaveTextContent('09:00–10:00')
    expect(info).toHaveTextContent('Агент в помещении: Зал (point-room)')
  })

  it('показывает вход в помещение и отсутствие записи без расписания', () => {
    const map = makeMap()
    const inside = makeSelected({
      phase: 'inside',
      status: 'inside',
      targetRecordId: null,
      targetOccurrenceIndex: null,
      goalPointId: null,
      insidePointId: 'point-room',
      velocity: { x: 0, y: 0 },
      speedMps: 0,
      route: null,
    })
    const { rerender } = render(
      <SimulationCanvas
        map={map}
        snapshot={makeSnapshot(inside)}
        agents={agents}
        onSelectAgent={vi.fn()}
      />,
    )
    expect(screen.getByTestId('simulation-agent-info')).toHaveTextContent(
      'Агент в помещении: Зал (point-room)',
    )
    expect(screen.getByTestId('simulation-agent-info')).not.toHaveTextContent(
      'Текущая запись расписанияrecord-1',
    )

    rerender(
      <SimulationCanvas
        map={map}
        snapshot={makeSnapshot(makeSelected())}
        agents={agents}
        onSelectAgent={vi.fn()}
      />,
    )
    const info = screen.getByTestId('simulation-agent-info')
    expect(info).toHaveTextContent('record-1')
    expect(info).toHaveTextContent(
      'Детали записи недоступны без переданного расписания.',
    )
  })
})

describe('SimulationCanvas: выбор ЛКМ', () => {
  it('вызывает onSelectAgent с ID по мировым координатам и сбрасывает выбор по пустому месту', () => {
    const onSelectAgent = vi.fn()
    render(
      <SimulationCanvas
        map={makeMap()}
        snapshot={makeSnapshot(null)}
        agents={agents}
        onSelectAgent={onSelectAgent}
      />,
    )
    const handler = canvasMock.props?.toolHandlers?.onPointerDown
    expect(handler).toBeTypeOf('function')

    const baseEvent = {
      pointerId: 1,
      button: 0,
      buttons: 1,
      clientX: 0,
      clientY: 0,
      screen: { x: 0, y: 0 },
      world: { x: 10.1, y: 10.1 },
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      originalEvent: {} as PointerEvent,
    } satisfies CanvasPointerEvent

    handler!(baseEvent)
    expect(onSelectAgent).toHaveBeenLastCalledWith('agent-1')

    handler!({ ...baseEvent, world: { x: 50, y: 50 } })
    expect(onSelectAgent).toHaveBeenLastCalledWith(null)

    // Правая кнопка не выбирает.
    const callbackCount = onSelectAgent.mock.calls.length
    handler!({ ...baseEvent, button: 2 })
    expect(onSelectAgent).toHaveBeenCalledTimes(callbackCount)
  })

  it('выбирает того же агента после панорамы и зума через общие преобразования', () => {
    const onSelectAgent = vi.fn()
    render(
      <SimulationCanvas
        map={makeMap()}
        snapshot={makeSnapshot(null)}
        agents={agents}
        onSelectAgent={onSelectAgent}
      />,
    )
    const handler = canvasMock.props!.toolHandlers!.onPointerDown!
    const viewport = { cssWidth: 800, cssHeight: 600, dpr: 1 }
    const camera = { center: { x: 18, y: 14 }, zoom: 8 }
    const screen = worldToScreen({ x: 20, y: 20 }, camera, viewport)
    const world = screenToWorld(screen, camera, viewport)
    handler({
      pointerId: 1,
      button: 0,
      buttons: 1,
      clientX: 0,
      clientY: 0,
      screen,
      world,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      originalEvent: {} as PointerEvent,
    })
    expect(onSelectAgent).toHaveBeenCalledWith('agent-2')
  })
})


function pointerDownAt(
  world: { x: number; y: number },
  button = 0,
): CanvasPointerEvent {
  return {
    pointerId: 1,
    button,
    buttons: 1,
    clientX: 0,
    clientY: 0,
    screen: { x: 0, y: 0 },
    world,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    originalEvent: {} as PointerEvent,
  }
}

describe('SimulationCanvas: выбор точки карты и поле потоков', () => {
  it('до старта выбирает точку по мировым координатам, показывает карточку и снимает выбор пустым кликом', () => {
    const map = makeMap()
    const onSelectAgent = vi.fn()
    const onSelectPoint = vi.fn()
    render(
      <SimulationCanvas
        map={map}
        snapshot={null}
        agents={agents}
        onSelectAgent={onSelectAgent}
        onSelectPoint={onSelectPoint}
      />,
    )
    const handler = canvasMock.props!.toolHandlers!.onPointerDown!
    act(() => handler(pointerDownAt({ x: 5, y: 5 })))

    expect(onSelectPoint).toHaveBeenLastCalledWith('point-start')
    expect(onSelectAgent).toHaveBeenLastCalledWith(null)
    const info = screen.getByTestId('simulation-point-info')
    expect(info).toHaveAttribute('data-point-id', 'point-start')
    expect(info).toHaveTextContent('Вход')
    expect(info).toHaveTextContent('ID: point-start')
    expect(info).toHaveTextContent('Координаты: 5.00; 5.00 м')
    expect(info).toHaveTextContent('Занятость: 0/500')
    expect(info).toHaveTextContent('Пропускная способность: 2.00 чел/с')
    expect(info).not.toHaveTextContent('Очереди:')
    expect(screen.queryByTestId('simulation-agent-info')).not.toBeInTheDocument()

    const checkbox = screen.getByRole('checkbox', { name: 'Поле потоков' })
    expect(checkbox).toBeDisabled()
    expect(checkbox).not.toBeChecked()
    expect(
      screen.getByTestId('simulation-point-flow-field-unavailable'),
    ).toHaveTextContent('Поле потоков недоступно')

    act(() => handler(pointerDownAt({ x: 90, y: 90 })))
    expect(onSelectPoint).toHaveBeenLastCalledWith(null)
    expect(onSelectAgent).toHaveBeenLastCalledWith(null)
    expect(screen.queryByTestId('simulation-point-info')).not.toBeInTheDocument()
  })

  it('сохраняет выбранную точку на снимках и обновляет занятость и очереди', () => {
    const map = makeMap()
    const first = makeSnapshot(makeSelected(), {
      points: [
        {
          pointId: 'point-room',
          name: 'Зал',
          position: { x: 20, y: 20 },
          capacity: 120,
          throughput: 1.5,
          occupancy: 1,
          freeCapacity: 119,
          entryQueueLength: 2,
          exitQueueLength: 1,
        },
      ],
    })
    const { rerender } = render(
      <SimulationCanvas
        map={map}
        snapshot={first}
        agents={agents}
        selectedPointId="point-room"
        onSelectPoint={vi.fn()}
        onSelectAgent={vi.fn()}
      />,
    )
    const info = screen.getByTestId('simulation-point-info')
    expect(info).toHaveTextContent('Зал')
    expect(info).toHaveTextContent('Занятость: 1/120')
    expect(info).toHaveTextContent('Очереди: вход 2 · выход 1')
    expect(info).toHaveAttribute('data-entry-queue', '2')
    expect(info).toHaveAttribute('data-exit-queue', '1')
    // Карточка точки заменяет карточку агента из того же снимка.
    expect(screen.queryByTestId('simulation-agent-info')).not.toBeInTheDocument()

    const next = makeSnapshot(
      makeSelected({ position: { x: 12, y: 12 } }),
      {
        sequence: 2,
        points: [
          {
            pointId: 'point-room',
            name: 'Зал',
            position: { x: 20, y: 20 },
            capacity: 120,
            throughput: 1.5,
            occupancy: 3,
            freeCapacity: 117,
            entryQueueLength: 0,
            exitQueueLength: 4,
          },
        ],
      },
    )
    rerender(
      <SimulationCanvas
        map={map}
        snapshot={next}
        agents={agents}
        selectedPointId="point-room"
        onSelectPoint={vi.fn()}
        onSelectAgent={vi.fn()}
      />,
    )
    const updated = screen.getByTestId('simulation-point-info')
    expect(updated).toHaveAttribute('data-point-id', 'point-room')
    expect(updated).toHaveTextContent('Занятость: 3/120')
    expect(updated).toHaveTextContent('Очереди: вход 0 · выход 4')
    expect(screen.queryByTestId('simulation-agent-info')).not.toBeInTheDocument()
  })

  it('переключает агент и точку взаимоисключающе, клик по пустому месту снимает оба выбора', () => {
    const map = makeMap()
    const onSelectAgent = vi.fn()
    const onSelectPoint = vi.fn()
    render(
      <SimulationCanvas
        map={map}
        snapshot={makeSnapshot(makeSelected())}
        agents={agents}
        onSelectAgent={onSelectAgent}
        onSelectPoint={onSelectPoint}
      />,
    )
    expect(screen.getByTestId('simulation-agent-info')).toBeInTheDocument()
    const handler = canvasMock.props!.toolHandlers!.onPointerDown!

    act(() => handler(pointerDownAt({ x: 5, y: 5 })))
    expect(onSelectPoint).toHaveBeenLastCalledWith('point-start')
    expect(onSelectAgent).toHaveBeenLastCalledWith(null)
    expect(screen.getByTestId('simulation-point-info')).toBeInTheDocument()
    expect(screen.queryByTestId('simulation-agent-info')).not.toBeInTheDocument()

    act(() => handler(pointerDownAt({ x: 10, y: 10 })))
    expect(onSelectPoint).toHaveBeenLastCalledWith(null)
    expect(onSelectAgent).toHaveBeenLastCalledWith('agent-1')
    expect(screen.queryByTestId('simulation-point-info')).not.toBeInTheDocument()
    expect(screen.getByTestId('simulation-agent-info')).toBeInTheDocument()

    act(() => handler(pointerDownAt({ x: 95, y: 95 })))
    expect(onSelectPoint).toHaveBeenLastCalledWith(null)
    expect(onSelectAgent).toHaveBeenLastCalledWith(null)
  })

  it('включает галочку «Поле потоков» только при наличии рассчитанного поля', () => {
    const map = makeMap()
    const onToggle = vi.fn()
    const field: FlowFieldView = {
      pointId: 'point-room',
      originX: 0,
      originY: 0,
      columns: 2,
      rows: 1,
      cellSizeM: 1,
      directions: new Uint8Array([1, 2]),
    }
    const { rerender } = render(
      <SimulationCanvas
        map={map}
        snapshot={null}
        agents={agents}
        selectedPointId="point-room"
        onSelectPoint={vi.fn()}
        onSelectAgent={vi.fn()}
        flowField={null}
        flowFieldUnavailableReason="Нет поля"
        onFlowFieldEnabledChange={onToggle}
      />,
    )
    const unavailable = screen.getByRole('checkbox', { name: 'Поле потоков' })
    expect(unavailable).toBeDisabled()
    expect(
      screen.getByTestId('simulation-point-flow-field-unavailable'),
    ).toHaveTextContent('Нет поля')
    fireEvent.click(unavailable)
    expect(onToggle).not.toHaveBeenCalled()

    rerender(
      <SimulationCanvas
        map={map}
        snapshot={null}
        agents={agents}
        selectedPointId="point-room"
        onSelectPoint={vi.fn()}
        onSelectAgent={vi.fn()}
        flowField={field}
        onFlowFieldEnabledChange={onToggle}
      />,
    )
    const checkbox = screen.getByRole('checkbox', { name: 'Поле потоков' })
    expect(checkbox).toBeEnabled()
    expect(checkbox).not.toBeChecked()
    fireEvent.click(checkbox)
    expect(checkbox).toBeChecked()
    expect(onToggle).toHaveBeenLastCalledWith(true)
    expect(screen.getByTestId('simulation-point-info')).toHaveAttribute(
      'data-flow-field-checked',
      'true',
    )
    fireEvent.click(checkbox)
    expect(checkbox).not.toBeChecked()
    expect(onToggle).toHaveBeenLastCalledWith(false)
  })

  it('без opt-in выбора точки клик по точке не открывает карточку', () => {
    const map = makeMap()
    const onSelectAgent = vi.fn()
    render(
      <SimulationCanvas
        map={map}
        snapshot={null}
        agents={agents}
        onSelectAgent={onSelectAgent}
      />,
    )
    const handler = canvasMock.props!.toolHandlers!.onPointerDown!
    handler(pointerDownAt({ x: 5, y: 5 }))
    expect(onSelectAgent).toHaveBeenLastCalledWith(null)
    expect(screen.queryByTestId('simulation-point-info')).not.toBeInTheDocument()
  })
})
