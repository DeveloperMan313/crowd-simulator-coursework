import { describe, expect, it } from 'vitest'
import { readCrowdrec } from '@/engine/recording'
import type { SimulationLaunchInput } from './types'
import { createSimulationLaunchSnapshot, validateSimulationLaunch } from './launch'
import { SimulationRun } from './simulation-run'
import { makeSmallLaunchInput } from './test-scene'
import { tryParseLocalDateTime } from '@/models/time'

const PERIOD = {
  start: '2026-05-01T09:00',
  end: '2026-05-01T09:01',
}

function prepareRun(run: SimulationRun): void {
  for (const _ of run.prepare()) {
    // Подготовка полей, физики и начального снимка записи.
  }
}

function makeRecordedRun(
  overrides: Partial<SimulationLaunchInput> = {},
): SimulationRun {
  const input: SimulationLaunchInput = {
    ...makeSmallLaunchInput({
      period: PERIOD,
      renderEnabled: false,
      settings: { stepFrequencyHz: 10, seed: 11 },
    }),
    recordingIntervalSeconds: 0.5,
    ...overrides,
  }
  const result = createSimulationLaunchSnapshot(input)
  if (!result.ok) throw new Error('Запуск отклонён')
  const run = new SimulationRun(result.snapshot)
  prepareRun(run)
  return run
}

describe('запись .crowdrec в SimulationRun', () => {
  it('отклоняет неположительный интервал записи в проверке запуска', () => {
    const input = {
      ...makeSmallLaunchInput({ period: PERIOD }),
      recordingIntervalSeconds: 0,
    }
    const validation = validateSimulationLaunch(input)
    expect(validation.ready).toBe(false)
    expect(
      validation.issues.some(
        (issue) =>
          issue.code === 'INVALID_SETTINGS' &&
          issue.field === 'recordingIntervalSeconds',
      ),
    ).toBe(true)
  })

  it('пишет начальный и интервальные снимки с очередями, финализирует и отдаёт копии', async () => {
    const points = makeSmallLaunchInput({ period: PERIOD }).map.points.map(
      (point) =>
        point.id === 'room-a'
          ? {
              ...point,
              room: { capacity: 1, throughput: 0.1 },
            }
          : point,
    )
    const input: SimulationLaunchInput = {
      ...makeSmallLaunchInput({
        period: PERIOD,
        renderEnabled: false,
        points,
        members: [
          {
            id: 'agent-1',
            fullName: 'Агент 1',
            radiusM: 0.25,
            maxSpeedMps: 2,
            accelerationMps2: 10,
          },
          {
            id: 'agent-2',
            fullName: 'Агент 2',
            radiusM: 0.25,
            maxSpeedMps: 2,
            accelerationMps2: 10,
          },
        ],
        bindings: [{ groupId: 'group-1', startPointId: 'start', count: 2 }],
        records: [
          {
            id: 'r-a',
            groupId: 'group-1',
            destinationPointId: 'room-a',
            interval: { start: '09:00', end: '09:01' },
            rule: { kind: 'date', date: '2026-05-01' },
          },
        ],
        settings: { stepFrequencyHz: 10, seed: 11 },
      }),
      recordingIntervalSeconds: 0.5,
    }
    const result = createSimulationLaunchSnapshot(input)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.recordingIntervalSeconds).toBe(0.5)
    const run = new SimulationRun(result.snapshot)
    prepareRun(run)
    expect(run.recordingIntervalSeconds).toBe(0.5)
    expect(run.recordingSnapshotCount).toBe(1)
    expect(run.isRecordingFinalized).toBe(false)

    for (let step = 0; step < 35; step += 1) run.step()
    const pausedBytes = await run.exportRecording()
    const pauseRecording = await readCrowdrec(pausedBytes)
    expect(pauseRecording.finalized).toBe(false)
    expect(pauseRecording.intervalSeconds).toBe(0.5)
    expect(pauseRecording.snapshotCount).toBeGreaterThan(2)
    expect(pauseRecording.metadata.launch.renderEnabled).toBe(false)
    const first = await pauseRecording.getSnapshot(0)
    expect(first.index).toBe(0)
    expect(first.kind).toBe('initial')
    expect(first.step).toBe(0)
    expect(first.modelTimeMs).toBe(tryParseLocalDateTime(PERIOD.start))
    expect(first.state.x[0]).toBe(1)
    const queueSnapshot = (
      await Promise.all(
        Array.from({ length: pauseRecording.snapshotCount }, (_, index) =>
          pauseRecording.getSnapshot(index),
        ),
      )
    ).find((snapshot) => {
      const room = snapshot.points.find((point) => point.pointId === 'room-a')
      return room?.occupancy === 1 && room.entryQueueLength > 0
    })
    expect(queueSnapshot).toBeDefined()
    expect(
      queueSnapshot?.points.find((point) => point.pointId === 'room-a'),
    ).toMatchObject({
      pointId: 'room-a',
      capacity: 1,
      throughput: 0.1,
      occupancy: 1,
      freeCapacity: 0,
      entryQueueLength: 1,
    })

    const finalBytes = await run.finalizeRecording()
    expect(run.isRecordingFinalized).toBe(true)
    expect(await run.finalizeRecording()).toBe(finalBytes)
    const finalRecording = await readCrowdrec(finalBytes)
    expect(finalRecording.finalized).toBe(true)
    const last = await finalRecording.getSnapshot(
      finalRecording.snapshotCount - 1,
    )
    // Последний интервальный снимок пришёлся ровно на 3.5 с; финализация
    // с тем же временем не дублирует его (см. контракт SimulationRecorder).
    expect(last.kind).toBe('interval')
    expect(last.modelTimeMs).toBe(
      tryParseLocalDateTime(PERIOD.start)! + 3500,
    )
    const exportedAgain = await run.exportRecording()
    expect(Array.from(exportedAgain)).toEqual(Array.from(finalBytes))
  })

  it('сбрасывает запись вместе с запуском и сохраняет экспорт до reset', async () => {
    const run = makeRecordedRun()
    for (let step = 0; step < 6; step += 1) run.step()
    const beforeReset = await run.exportRecording()
    const beforeRecording = await readCrowdrec(beforeReset)
    expect(beforeRecording.snapshotCount).toBeGreaterThan(1)
    const token = run.recordingToken

    run.reset()
    expect(run.recordingToken).toBeGreaterThan(token)
    expect(run.recordingSnapshotCount).toBe(1)
    expect(run.isRecordingFinalized).toBe(false)
    // Ранее экспортированные байты остаются самостоятельным файлом.
    expect((await readCrowdrec(beforeReset)).snapshotCount).toBe(
      beforeRecording.snapshotCount,
    )
    const afterReset = await run.exportRecording()
    const resetRecording = await readCrowdrec(afterReset)
    expect(resetRecording.snapshotCount).toBe(1)
    const first = await resetRecording.getSnapshot(0)
    expect(first.kind).toBe('initial')
    expect(first.step).toBe(0)
    expect(first.modelTimeMs).toBe(tryParseLocalDateTime(PERIOD.start))
    run.step()
    expect(run.recordingSnapshotCount).toBe(1)
    run.reset()
    expect(run.recordingSnapshotCount).toBe(1)
  })
})
