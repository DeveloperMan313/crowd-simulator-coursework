import { describe, expect, it } from 'vitest'
import {
  createSimulationLaunchSnapshot,
  type SimulationLaunchInput,
  type SimulationPreparationProgress,
  type SimulationStepObservation,
} from './index'
import { SimulationRun } from './simulation-run'
import {
  createSimulationPhysics,
  prepareSimulationNavigation,
} from './adapters'
import {
  makeSmallApproachLaunchInput,
  makeSmallLaunchInput,
  makeUnreachableLaunchInput,
  makeOversizedRadiusLaunchInput,
  makeStartMap,
} from './test-scene'
import { tryParseLocalDateTime } from '@/models/time'

function launchSnapshot(input: SimulationLaunchInput) {
  const result = createSimulationLaunchSnapshot(input)
  if (!result.ok) {
    throw new Error(
      `Запуск отклонён: ${[...result.validation.diagnostics, ...result.validation.issues]
        .map((item) => item.message)
        .join('; ')}`,
    )
  }
  return result.snapshot
}

function prepareRun(run: SimulationRun): SimulationPreparationProgress[] {
  const progress: SimulationPreparationProgress[] = []
  for (const item of run.prepare()) progress.push(item)
  return progress
}

function arrayFromState(run: SimulationRun) {
  const snapshot = run.captureStateSnapshot()
  return {
    step: snapshot.step,
    modelTimeMs: snapshot.modelTimeMs,
    x: Array.from(snapshot.state.x),
    y: Array.from(snapshot.state.y),
    vx: Array.from(snapshot.state.vx),
    vy: Array.from(snapshot.state.vy),
    active: Array.from(snapshot.state.active),
  }
}

describe('ядро последовательного расчёта', () => {
  it('готовит Flow Field с прогрессом и ведёт агента с входом и выходом', () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } }),
    )
    const observations: SimulationStepObservation[] = []
    let hookCalls = 0
    const run = new SimulationRun(snapshot, {
      hooks: {
        onStep(observation) {
          hookCalls += 1
          observations.push(observation)
        },
      },
    })

    const progress = prepareRun(run)
    expect(progress.some((item) => item.phase === 'grid')).toBe(true)
    expect(progress.some((item) => item.phase === 'fields')).toBe(true)
    expect(progress.some((item) => item.phase === 'runtime')).toBe(true)
    const complete = progress[progress.length - 1]
    expect(complete).toMatchObject({
      phase: 'complete',
      completed: 1,
      total: 1,
      fraction: 1,
    })

    const initial = run.captureStateSnapshot()
    expect(initial.step).toBe(0)
    expect(initial.count).toBe(1)
    expect(initial.elapsedSeconds).toBe(0)
    expect(initial.modelTimeMs).toBe(
      tryParseLocalDateTime(snapshot.period.start),
    )
    expect(Array.from(initial.state.active)).toEqual([1])
    expect(Array.from(initial.state.x)).toEqual([1])
    expect(Array.from(initial.state.y)).toEqual([2])
    expect(initial.points.find((point) => point.pointId === 'room-a')).toEqual({
      pointId: 'room-a',
      name: 'Зал A',
      position: { x: 4, y: 2 },
      capacity: 1,
      throughput: 2,
      occupancy: 0,
      freeCapacity: 1,
      entryQueueLength: 0,
      exitQueueLength: 0,
    })
    expect(initial.unreachableCount).toBe(0)
    expect(initial.selectedAgent).toBeNull()

    // Снимок — отдельная копия: изменение не затрагивает следующий снимок.
    initial.state.x[0] = 99
    expect(run.captureStateSnapshot().state.x[0]).toBe(1)

    run.selectAgent('agent-1')
    const selectedInitial = run.getSelectedAgentDetails()
    expect(selectedInitial).toMatchObject({
      agentId: 'agent-1',
      agentIndex: 0,
      groupId: 'group-1',
      fullName: 'Иванов Иван Иванович',
      radiusM: 0.25,
      maxSpeedMps: 10,
      accelerationMps2: 20,
      phase: 'on-map',
      status: 'moving',
      goalPointId: 'room-a',
      targetRecordId: 'r-a',
      targetOccurrenceIndex: 0,
      insidePointId: null,
      exitRequested: false,
      anchorPointId: 'start',
      speedMps: 0,
      velocity: { x: 0, y: 0 },
    })
    expect(selectedInitial?.route?.status).toBe('ok')
    expect(selectedInitial?.route?.goalPointId).toBe('room-a')
    expect(selectedInitial?.route?.points.length).toBeGreaterThanOrEqual(2)
    expect(selectedInitial?.route?.lengthM).toBeGreaterThan(0)

    let insideAAtStep = -1
    let exitedAAtStep = -1
    let enteredBAtStep = -1
    let insideSnapshot: ReturnType<SimulationRun['captureStateSnapshot']> | null =
      null
    let exitSnapshot: ReturnType<SimulationRun['captureStateSnapshot']> | null =
      null
    let frozenInsidePosition: { x: number; y: number } | null = null
    let insideAObservations = 0

    for (let index = 0; index < 700; index += 1) {
      const observation = run.step()
      expect(observation.completedSteps).toBe(index + 1)
      expect(observation.stepIndex).toBe(index)
      expect(observation.seed).toBe(0)
      for (const event of observation.roomEvents) {
        if (event.kind === 'entry' && event.pointId === 'room-a') {
          if (insideAAtStep < 0) insideAAtStep = observation.completedSteps
        }
        if (event.kind === 'exit' && event.pointId === 'room-a') {
          if (exitedAAtStep < 0) exitedAAtStep = observation.completedSteps
        }
        if (event.kind === 'entry' && event.pointId === 'room-b') {
          if (enteredBAtStep < 0) enteredBAtStep = observation.completedSteps
        }
      }
      const details = run.getSelectedAgentDetails()
      if (details?.phase === 'inside' && details.insidePointId === 'room-a') {
        insideAObservations += 1
        if (!frozenInsidePosition) {
          frozenInsidePosition = details.position
          insideSnapshot = run.captureStateSnapshot()
          expect(
            insideSnapshot.points.find((point) => point.pointId === 'room-a')
              ?.occupancy,
          ).toBe(1)
        } else {
          expect(details.position).toEqual(frozenInsidePosition)
        }
        expect(observation.activeMask[0]).toBe(0)
        expect(observation.goalPointIds[0]).toBeNull()
        expect(details.speedMps).toBe(0)
        expect(details.velocity).toEqual({ x: 0, y: 0 })
        expect(details.route).toBeNull()
      }
      if (
        exitedAAtStep > 0 &&
        observations.length >= exitedAAtStep &&
        !exitSnapshot
      ) {
        exitSnapshot = run.captureStateSnapshot()
        const afterExit = run.getSelectedAgentDetails()
        expect(afterExit?.phase).toBe('on-map')
        expect(afterExit?.goalPointId).toBe('room-b')
        expect(afterExit?.route?.goalPointId).toBe('room-b')
        expect(afterExit?.route?.status).toBe('ok')
      }
      if (enteredBAtStep > 0 && observations.length >= enteredBAtStep) break
    }

    expect(hookCalls).toBe(observations.length)
    expect(insideAAtStep).toBeGreaterThan(0)
    expect(insideAAtStep).toBeLessThan(40)
    expect(insideAObservations).toBeGreaterThan(500)
    expect(exitedAAtStep).toBeGreaterThan(insideAAtStep)
    expect(exitedAAtStep).toBeGreaterThanOrEqual(590)
    expect(enteredBAtStep).toBeGreaterThan(exitedAAtStep)
    expect(observations.some((item) => item.exitPlacements.length > 0)).toBe(true)
    expect(insideSnapshot).not.toBeNull()
    expect(exitSnapshot).not.toBeNull()
    expect(
      exitSnapshot?.points.find((point) => point.pointId === 'room-a')
        ?.occupancy,
    ).toBe(0)
    expect(exitSnapshot?.state.active[0]).toBe(1)
    expect(run.captureStateSnapshot().unreachableCount).toBe(0)

    const moved = arrayFromState(run)
    expect(moved.step).toBeGreaterThan(600)
    // Внутри помещения агент не двигался, а после выхода продолжил путь.
    const insidePosition = frozenInsidePosition!
    expect(insidePosition.x).toBeGreaterThan(3)
    expect(insidePosition.x).toBeLessThan(4.5)
  })

  it('детерминирован на одинаковых шагах и возвращается к началу сбросом', () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({ settings: { stepFrequencyHz: 10, seed: 123 } }),
    )
    const hiddenSnapshot = launchSnapshot(
      makeSmallLaunchInput({
        settings: { stepFrequencyHz: 10, seed: 123 },
        renderEnabled: false,
      }),
    )
    const first = new SimulationRun(snapshot)
    const second = new SimulationRun(snapshot)
    const hidden = new SimulationRun(hiddenSnapshot)
    prepareRun(first)
    prepareRun(second)
    prepareRun(hidden)

    for (let index = 0; index < 45; index += 1) {
      first.step()
      second.step()
      hidden.step()
    }
    const firstState = arrayFromState(first)
    expect(arrayFromState(second)).toEqual(firstState)
    expect(arrayFromState(hidden)).toEqual(firstState)
    expect(firstState.step).toBe(45)

    first.reset()
    expect(arrayFromState(first)).toMatchObject({
      step: 0,
      modelTimeMs: tryParseLocalDateTime(snapshot.period.start),
      x: [1],
      y: [2],
      vx: [0],
      vy: [0],
      active: [1],
    })
    for (let index = 0; index < 45; index += 1) {
      first.step()
    }
    expect(arrayFromState(first)).toEqual(firstState)
  })

  it('проходит период до конца и учитывает границу последнего шага', () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
        settings: { stepFrequencyHz: 10 },
      }),
    )
    const run = new SimulationRun(snapshot)
    prepareRun(run)
    expect(run.totalSteps).toBe(600)
    for (let step = 0; step < run.totalSteps; step += 1) {
      run.step()
    }
    expect(run.isCompleted).toBe(true)
    const end = run.captureStateSnapshot()
    expect(end.step).toBe(600)
    expect(end.elapsedSeconds).toBe(60)
    expect(end.modelTimeMs).toBe(tryParseLocalDateTime(snapshot.period.end))
    expect(() => run.step()).toThrow()

    run.reset()
    expect(run.isCompleted).toBe(false)
    expect(run.completedSteps).toBe(0)
    expect(run.captureStateSnapshot().step).toBe(0)
  })

  it('отмечает недостижимую цель и не двигает агента по чужой области', () => {
    const snapshot = launchSnapshot(makeUnreachableLaunchInput())
    const run = new SimulationRun(snapshot)
    prepareRun(run)
    run.selectAgent('agent-1')
    const initial = run.captureStateSnapshot()
    expect(initial.unreachableCount).toBe(1)
    expect(initial.unreachableAgentIds).toEqual([0])
    const details = initial.selectedAgent
    expect(details?.goalPointId).toBe('blocked-room')
    expect(details?.status).toBe('unreachable')
    expect(details?.route?.status).toBe('unreachable')
    expect(details?.route?.points).toEqual([])

    for (let index = 0; index < 20; index += 1) run.step()
    const after = run.captureStateSnapshot()
    expect(after.unreachableCount).toBe(1)
    expect(Array.from(after.state.x)).toEqual([1])
    expect(Array.from(after.state.y)).toEqual([2])
  })

  it('передаёт фактический радиус при выборе агента и различает слишком малый радиус', () => {
    const snapshot = launchSnapshot(makeSmallApproachLaunchInput())
    const run = new SimulationRun(snapshot)
    prepareRun(run)

    run.selectAgent('small')
    const small = run.getSelectedAgentDetails()
    expect(small?.radiusM).toBe(0.2)
    expect(small?.route?.status).toBe('unreachable')
    expect(small?.route?.reason).toBe('agent_too_small_for_common_approach')

    run.selectAgent('large')
    const large = run.getSelectedAgentDetails()
    expect(large?.radiusM).toBe(0.8)
    expect(large?.route?.status).toBe('ok')

    const startSmall = { x: 1, y: 4 }
    expect(small?.position).toEqual(startSmall)
    expect(run.captureStateSnapshot().unreachableCount).toBe(1)
    expect(run.captureStateSnapshot().unreachableAgentIds).toEqual([0])
    expect(small?.status).toBe('unreachable')
    const beforeLarge = large!.position
    for (let index = 0; index < 20; index += 1) run.step()
    const after = run.captureStateSnapshot()
    expect(after.unreachableCount).toBe(1)
    expect(after.unreachableAgentIds).toEqual([0])
    run.selectAgent('small')
    const smallAfter = run.getSelectedAgentDetails()
    expect(smallAfter?.position).toEqual(startSmall)
    expect(smallAfter?.status).toBe('unreachable')
    expect(smallAfter?.goalPointId).toBe('narrow-room')
    expect(smallAfter?.route?.status).toBe('unreachable')
    expect(smallAfter?.route?.reason).toBe(
      'agent_too_small_for_common_approach',
    )
    run.selectAgent('large')
    expect(run.getSelectedAgentDetails()?.position).not.toEqual(beforeLarge)
  })

  it('передаёт фактический радиус в getRouteLength адаптера навигации', () => {
    const input = makeSmallApproachLaunchInput()
    const iterator = prepareSimulationNavigation({
      map: input.map,
      activeParticipants: [{ radiusM: 0.8 }, { radiusM: 0.2 }],
      goalPointIds: ['narrow-room'],
      cellSizeM: 0.2,
    })
    let next = iterator.next()
    while (!next.done) next = iterator.next()
    const adapter = next.value
    const start = { x: 1, y: 4 }

    const smallRoute = adapter.getRoute('narrow-room', start, 0.2)
    const largeRoute = adapter.getRoute('narrow-room', start, 0.8)
    expect(smallRoute.status).toBe('unreachable')
    expect(smallRoute.reason).toBe('agent_too_small_for_common_approach')
    expect(largeRoute.status).toBe('ok')

    const smallLength = adapter.getRouteLength('narrow-room', start, 0.2)
    const largeLength = adapter.getRouteLength('narrow-room', start, 0.8)
    const defaultLength = adapter.getRouteLength('narrow-room', start)
    expect(smallLength).toBeNull()
    expect(largeLength).toBeCloseTo(largeRoute.lengthM, 9)
    expect(defaultLength).toBeCloseTo(largeLength!, 9)
  })

  it('выбрасывает RangeError подготовки при радиусе, не помещающемся в карту', () => {
    const snapshot = launchSnapshot(makeOversizedRadiusLaunchInput())
    const run = new SimulationRun(snapshot)
    expect(() => prepareRun(run)).toThrow(RangeError)
  })

  it('применяет несколько выходов точечно, не сбрасывая остальных агентов', () => {
    const map = makeStartMap()
    const count = 3
    const physics = createSimulationPhysics({
      map,
      count,
      parameters: {
        radiusM: [0.25, 0.25, 0.25],
        maxSpeedMps: [2, 2, 2],
        accelerationMps2: [1, 1, 1],
      },
      initialState: {
        x: [1, 2, 3],
        y: [2, 2, 2],
        vx: [0.5, 0.4, 0.3],
        vy: [0, 0.2, 0.1],
      },
      options: {},
    })
    const beforeMiddle = {
      x: physics.state.x[1],
      y: physics.state.y[1],
      vx: physics.state.vx[1],
      vy: physics.state.vy[1],
    }
    physics.applyExitPlacements([
      { agentIndex: 0, x: 4, y: 2 },
      { agentIndex: 2, x: 5, y: 2 },
    ])
    expect(physics.state.x[0]).toBe(4)
    expect(physics.state.y[0]).toBe(2)
    expect(physics.state.vx[0]).toBe(0)
    expect(physics.state.vy[0]).toBe(0)
    expect(physics.state.x[2]).toBe(5)
    expect(physics.state.y[2]).toBe(2)
    expect(physics.state.vx[2]).toBe(0)
    expect(physics.state.vy[2]).toBe(0)
    expect(physics.state.x[1]).toBe(beforeMiddle.x)
    expect(physics.state.y[1]).toBe(beforeMiddle.y)
    expect(physics.state.vx[1]).toBe(beforeMiddle.vx)
    expect(physics.state.vy[1]).toBe(beforeMiddle.vy)
  })

  it('оставляет место подключения аналитики и записи на каждом шаге', () => {
    const observations: SimulationStepObservation[] = []
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({ settings: { stepFrequencyHz: 10 } }),
    )
    const run = new SimulationRun(snapshot, {
      hooks: {
        onStep(observation) {
          observations.push({
            ...observation,
            activeMask: observation.activeMask.slice(),
            goalPointIds: [...observation.goalPointIds],
            roomEvents: [...observation.roomEvents],
            exitPlacements: [...observation.exitPlacements],
          })
        },
      },
    })
    prepareRun(run)
    run.step()
    run.step()
    expect(observations).toHaveLength(2)
    expect(observations[0]?.completedSteps).toBe(1)
    expect(observations[1]?.completedSteps).toBe(2)
    expect(observations[1]?.dtSeconds).toBe(0.1)
    expect(observations[0]?.seed).toBe(0)
    expect(observations[0]?.state.x.length).toBe(1)
  })
})
