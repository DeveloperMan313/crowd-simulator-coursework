import { describe, expect, it } from 'vitest'
import type { Agent } from '@/models/group'
import type { SelectedAgentDetails, SimulationStateSnapshot } from '@/engine/core'
import type { SnapshotMessage } from '@/engine/worker'
import { screenToWorld, worldToScreen } from '@/renderer/camera'
import { makeMap, makeRecord, makeSchedule } from '@/test/fixtures'
import {
  computeVelocityArrow,
  formatOccupancy,
  occupancyRatio,
  pickAgentAtWorldPoint,
  pickMapPointAtWorldPoint,
} from './geometry'
import {
  describeScheduleRule,
  findScheduleRecord,
  formatPointLabel,
} from './schedule-format'
import { normalizeSimulationSnapshot } from './snapshot'

function makeAgent(id: string, radiusM = 0.5): Agent {
  return {
    id,
    fullName: `Агент ${id}`,
    radiusM,
    maxSpeedMps: 1.4,
    accelerationMps2: 1.5,
  }
}

function makeMessage(
  overrides: Partial<SnapshotMessage> = {},
): SnapshotMessage {
  return {
    protocolVersion: 1,
    kind: 'snapshot',
    runId: 'run-1',
    sequence: 1,
    status: 'paused',
    step: 1,
    modelTimeMs: 1000,
    elapsedSeconds: 1,
    periodStartMs: 0,
    periodEndMs: 10000,
    seed: 7,
    speed: 1,
    count: 2,
    x: new Float64Array([10, 20]),
    y: new Float64Array([10, 20]),
    vx: new Float64Array([1, 0]),
    vy: new Float64Array([0, 0]),
    active: new Uint8Array([1, 0]),
    goalPointIds: [null, null],
    points: [],
    unreachableCount: 0,
    unreachableAgentIds: [],
    unreachableGoalCount: 0,
    selectedAgent: null,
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

describe('нормализация снимка эксперимента', () => {
  it('поддерживает сообщение Worker, состояние движка и вид контроллера', () => {
    const message = makeMessage({ selectedAgent: makeSelected() })
    const fromMessage = normalizeSimulationSnapshot(message)
    expect(fromMessage.frame?.x[0]).toBe(10)
    expect(fromMessage.frame?.points).toEqual([])
    expect(fromMessage.selectedAgent?.agentId).toBe('agent-1')

    const stateSnapshot: SimulationStateSnapshot = {
      step: 2,
      modelTimeMs: 2000,
      elapsedSeconds: 2,
      periodStartMs: 0,
      periodEndMs: 10000,
      count: 2,
      state: {
        x: new Float64Array([11, 21]),
        y: new Float64Array([12, 22]),
        vx: new Float64Array([2, 0]),
        vy: new Float64Array([0, 0]),
        active: new Uint8Array([1, 1]),
      },
      goalPointIds: ['point-room', null],
      points: [],
      unreachableCount: 0,
      unreachableAgentIds: [],
      unreachableGoalCount: 0,
      unreachableGoalIds: [],
      selectedAgent: null,
    }
    const fromState = normalizeSimulationSnapshot(stateSnapshot)
    expect(fromState.frame?.count).toBe(2)
    expect(fromState.frame?.x[1]).toBe(21)
    expect(fromState.frame?.active[1]).toBe(1)

    const selected = makeSelected({ velocity: { x: 0, y: 2 }, speedMps: 2 })
    const view = normalizeSimulationSnapshot({
      snapshot: message,
      selectedAgent: selected,
    })
    expect(view.frame?.x[0]).toBe(10)
    expect(view.selectedAgent).toBe(selected)

    expect(
      normalizeSimulationSnapshot({ snapshot: null, selectedAgent: selected }).frame,
    ).toBeNull()
    expect(normalizeSimulationSnapshot(null)).toEqual({
      frame: null,
      selectedAgent: null,
    })
  })
})

describe('выбор агента через общие мировые координаты', () => {
  const agents = [makeAgent('agent-1', 0.5), makeAgent('agent-2', 0.5)]
  const frame = normalizeSimulationSnapshot(
    makeMessage({
      x: new Float64Array([10, 20]),
      y: new Float64Array([10, 20]),
      active: new Uint8Array([1, 1]),
    }),
  ).frame

  it('после панорамы и зума выбирает того же агента по новому экранному положению', () => {
    const viewport = { cssWidth: 800, cssHeight: 600, dpr: 1 }
    const cameras = [
      { center: { x: 0, y: 0 }, zoom: 1 },
      { center: { x: 35, y: -15 }, zoom: 12 },
      { center: { x: 1000, y: 2000 }, zoom: 0.25 },
    ]
    for (const camera of cameras) {
      const screen = worldToScreen({ x: 10.2, y: 9.9 }, camera, viewport)
      const world = screenToWorld(screen, camera, viewport)
      expect(pickAgentAtWorldPoint(agents, frame, world, camera.zoom)).toBe(
        'agent-1',
      )
      const screen2 = worldToScreen({ x: 20.1, y: 20.1 }, camera, viewport)
      const world2 = screenToWorld(screen2, camera, viewport)
      expect(pickAgentAtWorldPoint(agents, frame, world2, camera.zoom)).toBe(
        'agent-2',
      )
    }
  })

  it('учитывает только активных, при перекрытии выбирает ближайший центр', () => {
    const hiddenFrame = normalizeSimulationSnapshot(
      makeMessage({
        x: new Float64Array([10, 20]),
        y: new Float64Array([10, 20]),
        active: new Uint8Array([0, 1]),
      }),
    ).frame
    expect(
      pickAgentAtWorldPoint(agents, hiddenFrame, { x: 10, y: 10 }, 10),
    ).toBeNull()
    expect(
      pickAgentAtWorldPoint(agents, hiddenFrame, { x: 20, y: 20 }, 10),
    ).toBe('agent-2')

    const overlapAgents = [
      makeAgent('left', 2),
      makeAgent('right', 2),
    ]
    const overlapFrame = normalizeSimulationSnapshot(
      makeMessage({
        count: 2,
        x: new Float64Array([10, 12]),
        y: new Float64Array([10, 10]),
        active: new Uint8Array([1, 1]),
      }),
    ).frame
    expect(
      pickAgentAtWorldPoint(overlapAgents, overlapFrame, { x: 11.4, y: 10 }, 10),
    ).toBe('right')
    expect(
      pickAgentAtWorldPoint(overlapAgents, overlapFrame, { x: 10.6, y: 10 }, 10),
    ).toBe('left')
    expect(
      pickAgentAtWorldPoint(overlapAgents, overlapFrame, { x: 50, y: 50 }, 10),
    ).toBeNull()
    expect(
      pickAgentAtWorldPoint(agents, frame, { x: Number.NaN, y: 0 }, 10),
    ).toBeNull()
    expect(pickAgentAtWorldPoint(agents, null, { x: 10, y: 10 }, 10)).toBeNull()
  })
})

describe('выбор точки карты через общие мировые координаты', () => {
  const map = makeMap()

  it('учитывает зум, DPR и выбирает ближайшую точку среди пересекающихся допусков', () => {
    const viewport = { cssWidth: 800, cssHeight: 600, dpr: 2 }
    const camera = { center: { x: 12, y: 13 }, zoom: 40 }
    const screen = worldToScreen({ x: 20, y: 20 }, camera, viewport)
    const world = screenToWorld(screen, camera, viewport)
    expect(pickMapPointAtWorldPoint(map, world, camera.zoom)).toBe(
      'point-room',
    )
    // Допуск 10 CSS px при зуме 40 — 0.25 м; точка чуть дальше не выбирается.
    expect(
      pickMapPointAtWorldPoint(map, { x: 20.3, y: 20 }, camera.zoom),
    ).toBeNull()
    expect(pickMapPointAtWorldPoint(map, { x: 5.1, y: 5.1 }, 10)).toBe(
      'point-start',
    )
    expect(pickMapPointAtWorldPoint(map, { x: 90, y: 90 }, 10)).toBeNull()
    expect(
      pickMapPointAtWorldPoint(map, { x: Number.NaN, y: 5 }, 10),
    ).toBeNull()
    expect(pickMapPointAtWorldPoint(null, { x: 5, y: 5 }, 10)).toBeNull()
  })
})

describe('вектор скорости и заполненность помещений', () => {
  it('строит вектор по текущей скорости и не рисует нулевой', () => {
    const arrow = computeVelocityArrow({ x: 5, y: 7 }, { x: 3, y: 4 }, 10)
    expect(arrow).not.toBeNull()
    expect(arrow!.start).toEqual({ x: 5, y: 7 })
    expect(arrow!.tip.x).toBeCloseTo(8, 10)
    expect(arrow!.tip.y).toBeCloseTo(11, 10)
    expect(arrow!.lengthM).toBeCloseTo(5, 10)
    expect(arrow!.left.x).toBeLessThan(arrow!.tip.x)
    expect(arrow!.right.x).toBeLessThan(arrow!.tip.x)

    const zoomed = computeVelocityArrow({ x: 5, y: 7 }, { x: 3, y: 4 }, 100)
    expect(zoomed!.tip).toEqual(arrow!.tip)
    expect(
      Math.hypot(
        zoomed!.left.x - zoomed!.tip.x,
        zoomed!.left.y - zoomed!.tip.y,
      ),
    ).toBeLessThan(
      Math.hypot(arrow!.left.x - arrow!.tip.x, arrow!.left.y - arrow!.tip.y),
    )

    expect(computeVelocityArrow({ x: 0, y: 0 }, { x: 0, y: 0 }, 1)).toBeNull()
    expect(
      computeVelocityArrow({ x: Number.NaN, y: 0 }, { x: 1, y: 0 }, 1),
    ).toBeNull()
  })

  it('ограничивает долю заполненности и форматирует показатель', () => {
    expect(occupancyRatio(5, 10)).toBe(0.5)
    expect(occupancyRatio(20, 10)).toBe(1)
    expect(occupancyRatio(-2, 10)).toBe(0)
    expect(occupancyRatio(1, 0)).toBe(0)
    expect(formatOccupancy({ occupancy: 12, capacity: 500 })).toBe('12/500')
    expect(formatOccupancy({ occupancy: 2.6, capacity: 3.2 })).toBe('3/3')
    expect(formatOccupancy({ occupancy: Number.NaN, capacity: 5 })).toBe('0/5')
  })
})

describe('текущая запись расписания для панели агента', () => {
  const map = makeMap()
  const schedule = makeSchedule({
    records: [
      makeRecord({
        id: 'record-1',
        rule: { kind: 'date', date: '2026-05-01' },
      }),
      makeRecord({
        id: 'record-2',
        interval: { start: '10:00', end: '11:00' },
        rule: { kind: 'weekdays', weekdays: [1, 3, 5] },
      }),
    ],
  })

  it('находит запись по ID и описывает правила', () => {
    expect(findScheduleRecord(schedule, 'record-2')?.destinationPointId).toBe(
      'point-room',
    )
    expect(findScheduleRecord(schedule, 'missing')).toBeNull()
    expect(findScheduleRecord(null, 'record-2')).toBeNull()
    expect(describeScheduleRule({ kind: 'date', date: '2026-05-01' })).toBe(
      'дата 2026-05-01',
    )
    expect(describeScheduleRule({ kind: 'daily' })).toBe('ежедневно')
    expect(
      describeScheduleRule({ kind: 'weekdays', weekdays: [1, 3, 5] }),
    ).toBe('дни недели: Пн, Ср, Пт')
    expect(
      describeScheduleRule({
        kind: 'dateRange',
        startDate: '2026-05-01',
        endDate: '2026-05-10',
      }),
    ).toBe('2026-05-01 — 2026-05-10')
    expect(
      describeScheduleRule({ kind: 'filter', expression: 'day % 2 == 0' }),
    ).toBe('фильтр: day % 2 == 0')
  })

  it('показывает имя точки и ID при отсутствии имени', () => {
    expect(formatPointLabel(map, 'point-room')).toBe('Зал (point-room)')
    expect(formatPointLabel(map, 'missing')).toBe('missing')
    expect(formatPointLabel(map, null)).toBe('—')
  })
})
