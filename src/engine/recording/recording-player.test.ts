import { describe, expect, it } from 'vitest'
import {
  createSimulationLaunchSnapshot,
  type PointLoadState,
  type SimulationLaunchSnapshot,
} from '@/engine/core'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { tryParseLocalDateTime } from '@/models/time'
import {
  SimulationRecorder,
  createCrowdrecPlayer,
  getRecordingSelectedAgent,
  readCrowdrec,
} from './index'

function launchSnapshot(): SimulationLaunchSnapshot {
  const result = createSimulationLaunchSnapshot(
    makeSmallLaunchInput({
      period: {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:01',
      },
    }),
  )
  if (!result.ok) throw new Error('Запуск отклонён')
  return result.snapshot
}

function makeSnapshot(
  launch: SimulationLaunchSnapshot,
  step: number,
  modelTimeMs: number,
  x: number,
  options: { inside?: boolean } = {},
) {
  const active = new Uint8Array([options.inside ? 0 : 1])
  const points: PointLoadState[] = launch.map.points.map((point) => {
    const occupancy = options.inside && point.id === 'room-a' ? 1 : 0
    return {
      pointId: point.id,
      name: point.name,
      position: { x: point.position.x, y: point.position.y },
      capacity: point.room.capacity,
      throughput: point.room.throughput,
      occupancy,
      freeCapacity: point.room.capacity - occupancy,
      entryQueueLength: 0,
      exitQueueLength: 0,
    }
  })
  return {
    step,
    modelTimeMs,
    count: 1,
    x: Float64Array.from([x]),
    y: Float64Array.from([2]),
    vx: Float64Array.from([options.inside ? 0 : 1]),
    vy: Float64Array.from([0]),
    active,
    goalPointIds: [options.inside ? null : 'room-a'],
    points,
    ...(options.inside ? { insidePointIds: ['room-a'] } : {}),
  }
}

describe('плеер записи .crowdrec', () => {
  it('воспроизводит, удерживает паузу, перематывает и выбирает агента', async () => {
    const launch = launchSnapshot()
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const recorder = new SimulationRecorder(launch, {
      intervalSeconds: 1,
      maxSnapshotsPerBlock: 2,
    })
    for (let index = 0; index < 6; index += 1) {
      recorder.recordSnapshot(
        makeSnapshot(launch, index, startMs + index * 1000, index + 1, {
          inside: index === 3,
        }),
      )
    }
    const bytes = await recorder.finalize()
    const recording = await readCrowdrec(bytes, { maxCachedBlocks: 1 })

    const player = await createCrowdrecPlayer(recording, {
      speed: 2,
      selectedAgentId: 'agent-1',
    })
    expect(player.getState()).toMatchObject({
      playing: false,
      speed: 2,
      modelTimeMs: startMs,
      snapshotIndex: 0,
      selectedAgentId: 'agent-1',
    })
    expect(player.getState().selectedAgent).toMatchObject({
      agentId: 'agent-1',
      fullName: 'Иванов Иван Иванович',
      position: { x: 1, y: 2 },
      active: true,
      phase: 'on-map',
      goalPointId: 'room-a',
    })

    const insideState = await player.seek(startMs + 3000)
    expect(insideState.snapshot.state.active[0]).toBe(0)
    expect(insideState.selectedAgent).toMatchObject({
      active: false,
      phase: 'inside',
      insidePointId: 'room-a',
      speedMps: 0,
      velocity: { x: 0, y: 0 },
    })

    await player.seek(startMs)
    player.play()
    player.setSpeed(2)
    const advanced = await player.advance(1000)
    expect(advanced.modelTimeMs).toBe(startMs + 2000)
    expect(advanced.snapshotIndex).toBe(2)
    expect(advanced.snapshot.state.x[0]).toBe(3)
    expect(advanced.playing).toBe(true)
    expect(advanced.selectedAgent).toMatchObject({
      position: { x: 3, y: 2 },
      velocity: { x: 1, y: 0 },
      speedMps: 1,
    })

    player.pause()
    const pausedState = player.getState()
    const afterPauseAdvance = await player.advance(10000)
    expect(afterPauseAdvance.modelTimeMs).toBe(pausedState.modelTimeMs)
    expect(afterPauseAdvance.snapshotIndex).toBe(pausedState.snapshotIndex)
    expect(afterPauseAdvance.playing).toBe(false)

    await player.seek(startMs + 1000)
    expect((await player.getState()).snapshot.state.x[0]).toBe(2)
    await player.seek(startMs + 5000)
    expect((await player.getState()).snapshot.state.x[0]).toBe(6)
    expect(player.getState().playing).toBe(false)

    const state = player.getState()
    expect(
      getRecordingSelectedAgent(state.snapshot, recording.agents, 'agent-1'),
    ).toMatchObject({ position: { x: 6, y: 2 } })

    expect(() => player.setSpeed(3)).toThrow(RangeError)
    expect(() => player.selectAgent('missing')).toThrow(RangeError)
    expect(player.selectAgent(null)).toBeNull()
    expect(player.selectAgent('agent-1')).toMatchObject({
      agentId: 'agent-1',
      position: { x: 6, y: 2 },
    })
    await expect(
      createCrowdrecPlayer(recording, { speed: 3 as never }),
    ).rejects.toThrow(RangeError)
    await expect(
      createCrowdrecPlayer(recording, { selectedAgentId: 'missing' }),
    ).rejects.toThrow(RangeError)
  })
})
