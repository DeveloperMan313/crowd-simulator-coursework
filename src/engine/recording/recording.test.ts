import { describe, expect, it } from 'vitest'
import {
  createSimulationLaunchSnapshot,
  SimulationRun,
  type PointLoadState,
  type SimulationLaunchInput,
  type SimulationLaunchSnapshot,
  type SimulationPreparationProgress,
  type SimulationStateSnapshot,
} from '@/engine/core'
import {
  makeSmallLaunchInput,
} from '@/engine/core/test-scene'
import { tryParseLocalDateTime } from '@/models/time'
import {
  CROWDREC_FORMAT_VERSION,
  CROWDREC_HEADER_SIZE,
  CROWDREC_LEGACY_FORMAT_VERSION,
  CROWDREC_LEGACY_HEADER_SIZE,
  SimulationRecorder,
  buildCrowdrecBytes,
  readCrowdrec,
  type CrowdrecInput,
  type RecordingSnapshot,
} from './index'
import { gzipBytes } from './gzip'

function launchSnapshot(input: SimulationLaunchInput): SimulationLaunchSnapshot {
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

function prepare(run: SimulationRun): SimulationPreparationProgress[] {
  const progress: SimulationPreparationProgress[] = []
  for (const item of run.prepare()) progress.push(item)
  return progress
}

function makeManualSource(
  launch: SimulationLaunchSnapshot,
  step: number,
  modelTimeMs: number,
  x: number,
  options: {
    y?: number
    vx?: number
    vy?: number
    active?: number
    goal?: string | null
    occupancyByPoint?: Readonly<Record<string, number>>
    insidePointIds?: readonly (string | null)[]
  } = {},
) {
  const count = 1
  const active = new Uint8Array([options.active ?? 1])
  const points: PointLoadState[] = launch.map.points.map((point) => {
    const occupancy = options.occupancyByPoint?.[point.id] ?? 0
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
    count,
    x: Float64Array.from([x]),
    y: Float64Array.from([options.y ?? 2]),
    vx: Float64Array.from([options.vx ?? 0]),
    vy: Float64Array.from([options.vy ?? 0]),
    active,
    goalPointIds: [options.goal === undefined ? 'room-a' : options.goal],
    points,
    ...(options.insidePointIds !== undefined
      ? { insidePointIds: options.insidePointIds }
      : {}),
  }
}

function compareState(
  snapshot: RecordingSnapshot,
  state: SimulationStateSnapshot,
): void {
  expect(Array.from(snapshot.state.x)).toEqual(Array.from(state.state.x))
  expect(Array.from(snapshot.state.y)).toEqual(Array.from(state.state.y))
  expect(Array.from(snapshot.state.vx)).toEqual(Array.from(state.state.vx))
  expect(Array.from(snapshot.state.vy)).toEqual(Array.from(state.state.vy))
  expect(Array.from(snapshot.state.active)).toEqual(
    Array.from(state.state.active),
  )
  expect(snapshot.goalPointIds).toEqual(state.goalPointIds)
  expect(snapshot.points).toHaveLength(state.points.length)
  state.points.forEach((point, index) => {
    expect(snapshot.points[index]).toEqual(point)
  })
}

function collectSnapshots(
  count: number,
  get: (index: number) => Promise<RecordingSnapshot>,
): Promise<RecordingSnapshot[]> {
  return Promise.all(Array.from({ length: count }, (_, index) => get(index)))
}

describe('запись .crowdrec', () => {
  it('пишет реальный запуск по модельному времени, без дрейфа и без рендера', async () => {
    const intervalSeconds = 1.25
    const baseInput = makeSmallLaunchInput({
      period: {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:01',
      },
      settings: { stepFrequencyHz: 2, seed: 42 },
    })
    const runWithRecording = async (renderEnabled: boolean) => {
      const input = { ...baseInput, renderEnabled }
      const snapshot = launchSnapshot(input)
      const recorder = new SimulationRecorder(snapshot, {
        intervalSeconds,
      })
      let run!: SimulationRun
      const hooks = recorder.createStepHook({
        captureState: () => run.captureStateSnapshot(),
      })
      run = new SimulationRun(snapshot, { hooks })
      prepare(run)
      recorder.recordInitialSnapshot(run.captureStateSnapshot())
      while (!run.isCompleted) run.step()
      const finalBytes = await recorder.finalize(run.captureStateSnapshot())
      return { snapshot, recorder, run, finalBytes }
    }

    const visible = await runWithRecording(true)
    const hidden = await runWithRecording(false)
    const visibleRecording = await readCrowdrec(visible.finalBytes)
    const hiddenRecording = await readCrowdrec(hidden.finalBytes)

    expect(visibleRecording.formatVersion).toBe(CROWDREC_FORMAT_VERSION)
    expect(visibleRecording.finalized).toBe(true)
    expect(visibleRecording.intervalSeconds).toBe(intervalSeconds)
    expect(visibleRecording.snapshotCount).toBe(visible.recorder.snapshotCount)
    expect(visibleRecording.metadata.launch.map).toEqual(visible.snapshot.map)
    expect(visibleRecording.metadata.launch.groups).toEqual(
      visible.snapshot.groups,
    )
    expect(visibleRecording.metadata.launch.schedule).toEqual(
      visible.snapshot.schedule,
    )
    expect(visibleRecording.metadata.launch.appliedSettings).toEqual(
      visible.snapshot.appliedSettings,
    )
    expect(visibleRecording.metadata.seed).toBe(42)
    expect(visibleRecording.metadata.launch.renderEnabled).toBe(true)
    expect(hiddenRecording.metadata.launch.renderEnabled).toBe(false)
    expect(visibleRecording.metadata.agents).toHaveLength(1)
    expect(visibleRecording.metadata.agents[0]).toMatchObject({
      agentIndex: 0,
      agentId: 'agent-1',
      groupId: 'group-1',
      fullName: 'Иванов Иван Иванович',
      radiusM: 0.25,
      maxSpeedMps: 10,
      accelerationMps2: 20,
      startPointId: 'start',
    })

    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const endMs = tryParseLocalDateTime('2026-05-01T09:01')!
    const dtMs = 500
    const intervalMs = intervalSeconds * 1000
    const totalSteps = Math.floor((endMs - startMs) / dtMs + 1e-9)
    const expected: { step: number; timeMs: number; kind: string }[] = [
      { step: 0, timeMs: startMs, kind: 'initial' },
    ]
    const seenSteps = new Set<number>([0])
    for (let anchorIndex = 1; ; anchorIndex += 1) {
      const anchorMs = anchorIndex * intervalMs
      if (anchorMs > endMs - startMs + 1e-6) break
      const step = Math.min(
        totalSteps,
        Math.max(1, Math.ceil((anchorMs - 1e-6) / dtMs)),
      )
      if (seenSteps.has(step)) continue
      seenSteps.add(step)
      expected.push({
        step,
        timeMs: startMs + step * dtMs,
        kind: step === totalSteps ? 'final' : 'interval',
      })
    }
    const lastTimeMs = startMs + totalSteps * dtMs
    if (!seenSteps.has(totalSteps)) {
      expected.push({ step: totalSteps, timeMs: lastTimeMs, kind: 'final' })
    } else {
      const last = expected[expected.length - 1]!
      if (last.step === totalSteps) last.kind = 'final'
    }

    const snapshots = await collectSnapshots(
      visibleRecording.snapshotCount,
      (index) => visibleRecording.getSnapshot(index),
    )
    expect(snapshots.map((item) => item.step)).toEqual(
      expected.map((item) => item.step),
    )
    expect(snapshots.map((item) => item.modelTimeMs)).toEqual(
      expected.map((item) => item.timeMs),
    )
    expect(snapshots.map((item) => item.kind)).toEqual(
      expected.map((item) => item.kind),
    )
    expect(snapshots[0]!.modelTimeMs).toBe(startMs)
    expect(snapshots[snapshots.length - 1]!.modelTimeMs).toBe(endMs)

    // Погрешность привязки к абсолютным моментам не накапливается.
    let previousAnchor = 0
    for (const snapshot of snapshots) {
      if (snapshot.kind !== 'interval') continue
      const elapsed = snapshot.modelTimeMs - startMs
      const anchorIndex = Math.ceil((previousAnchor + 1e-6) / intervalMs)
      const anchor = anchorIndex * intervalMs
      expect(elapsed).toBeGreaterThanOrEqual(anchor - 1e-6)
      expect(elapsed - anchor).toBeLessThan(dtMs + 1e-6)
      previousAnchor = anchor
    }

    // Сверяем каждый сохранённый снимок с состоянием независимого перезапуска.
    const verificationRun = new SimulationRun(visible.snapshot)
    prepare(verificationRun)
    const byStep = new Map<number, RecordingSnapshot>()
    for (const snapshot of snapshots) byStep.set(snapshot.step, snapshot)
    compareState(byStep.get(0)!, verificationRun.captureStateSnapshot())
    for (let step = 1; step <= totalSteps; step += 1) {
      verificationRun.step()
      const expectedSnapshot = byStep.get(step)
      if (!expectedSnapshot) continue
      const state = verificationRun.captureStateSnapshot()
      compareState(expectedSnapshot, state)
      for (let index = 0; index < state.count; index += 1) {
        if (expectedSnapshot.state.active[index] === 0) {
          expect(expectedSnapshot.insidePointIds[index]).not.toBeNull()
        } else {
          expect(expectedSnapshot.insidePointIds[index]).toBeNull()
        }
      }
    }

    // Запуск без рендера даёт ту же модельную шкалу и состояния снимков.
    expect(hiddenRecording.intervalSeconds).toBe(intervalSeconds)
    expect(hiddenRecording.snapshotCount).toBe(visibleRecording.snapshotCount)
    const hiddenSnapshots = await collectSnapshots(
      hiddenRecording.snapshotCount,
      (index) => hiddenRecording.getSnapshot(index),
    )
    expect(hiddenSnapshots.map((item) => item.modelTimeMs)).toEqual(
      snapshots.map((item) => item.modelTimeMs),
    )
    expect(hiddenSnapshots.map((item) => item.kind)).toEqual(
      snapshots.map((item) => item.kind),
    )
    for (let index = 0; index < snapshots.length; index += 1) {
      const left = snapshots[index]!
      const right = hiddenSnapshots[index]!
      expect(Array.from(right.state.x)).toEqual(Array.from(left.state.x))
      expect(Array.from(right.state.y)).toEqual(Array.from(left.state.y))
      expect(Array.from(right.state.vx)).toEqual(Array.from(left.state.vx))
      expect(Array.from(right.state.vy)).toEqual(Array.from(left.state.vy))
      expect(Array.from(right.state.active)).toEqual(
        Array.from(left.state.active),
      )
      expect(right.goalPointIds).toEqual(left.goalPointIds)
      expect(right.insidePointIds).toEqual(left.insidePointIds)
      expect(right.points).toEqual(left.points)
    }
  }, 30_000)

  it(
    'не теряет кадры при интервале в один шаг и держит сетку произвольных интервалов',
    async () => {
      const period = {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:01',
      }
      const startMs = tryParseLocalDateTime(period.start)!

      const runCase = async (hz: number, intervalSeconds: number) => {
        const snapshot = launchSnapshot(
          makeSmallLaunchInput({
            period,
            settings: { stepFrequencyHz: hz, seed: 42 },
            renderEnabled: false,
          }),
        )
        const recorder = new SimulationRecorder(snapshot, { intervalSeconds })
        let run!: SimulationRun
        const hooks = recorder.createStepHook({
          captureState: () => run.captureStateSnapshot(),
        })
        run = new SimulationRun(snapshot, { hooks })
        prepare(run)
        recorder.recordInitialSnapshot(run.captureStateSnapshot())
        while (!run.isCompleted) run.step()
        const bytes = await recorder.finalize(run.captureStateSnapshot())
        const secondFinalize = await recorder.finalize()
        expect(secondFinalize).toEqual(bytes)
        const recording = await readCrowdrec(bytes)
        const recorded = await collectSnapshots(
          recording.snapshotCount,
          (index) => recording.getSnapshot(index),
        )
        return { run, recording, recorded }
      }

      for (const hz of [3, 30]) {
        const { run, recording, recorded } = await runCase(hz, 1 / hz)
        const expectedSteps = Array.from(
          { length: run.totalSteps + 1 },
          (_, index) => index,
        )
        expect(recorded).toHaveLength(run.totalSteps + 1)
        expect(recording.snapshotCount).toBe(run.totalSteps + 1)
        expect(recorded.map((item) => item.step)).toEqual(expectedSteps)
        expect(recorded[0]!.kind).toBe('initial')
        expect(recorded.filter((item) => item.kind === 'final')).toHaveLength(1)
        expect(recorded[recorded.length - 1]!.kind).toBe('final')
        expect(recorded[recorded.length - 1]!.modelTimeMs).toBe(
          startMs + run.totalSteps * (1000 / hz),
        )
      }

      // Интервал не кратен шагу: отклонение от идеальной сетки ограничено
      // одним шагом модели и не растёт к концу периода.
      const intervalSeconds = 0.4
      const hz = 3
      const { run, recording, recorded } = await runCase(hz, intervalSeconds)
      const dtMs = 1000 / hz
      const intervalMs = intervalSeconds * 1000
      const expectedAnchors: { step: number; anchorMs: number }[] = []
      for (let anchorIndex = 1; ; anchorIndex += 1) {
        const anchorMs = anchorIndex * intervalMs
        if (anchorMs > run.totalSteps * dtMs + 1e-6) break
        const step = Math.min(
          run.totalSteps,
          Math.max(1, Math.ceil((anchorMs - 1e-6) / dtMs)),
        )
        if (expectedAnchors[expectedAnchors.length - 1]?.step === step) continue
        expectedAnchors.push({ step, anchorMs })
      }
      const automatic = recorded.filter((item) => item.kind !== 'initial')
      expect(automatic).toHaveLength(expectedAnchors.length)
      expect(automatic.map((item) => item.step)).toEqual(
        expectedAnchors.map((item) => item.step),
      )
      for (let index = 0; index < automatic.length; index += 1) {
        const item = automatic[index]!
        const anchor = expectedAnchors[index]!
        const lagMs = item.modelTimeMs - startMs - anchor.anchorMs
        expect(lagMs).toBeGreaterThanOrEqual(-1e-6)
        expect(lagMs).toBeLessThan(dtMs + 1e-6)
      }
      expect(recording.snapshotCount).toBe(recorded.length)
      expect(
        recorded.filter((item) => item.kind === 'final'),
      ).toHaveLength(1)
      expect(recorded[recorded.length - 1]!.kind).toBe('final')
    },
    60_000,
  )

  it('позволяет выгрузить запись на паузе и продолжить без потери снимков', async () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
        settings: { stepFrequencyHz: 2 },
      }),
    )
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const recorder = new SimulationRecorder(snapshot, {
      intervalSeconds: 1,
      maxSnapshotsPerBlock: 3,
    })
    recorder.recordInitialSnapshot(
      makeManualSource(snapshot, 0, startMs, 1),
    )
    recorder.recordSnapshot(makeManualSource(snapshot, 1, startMs + 1000, 2))
    recorder.recordSnapshot(makeManualSource(snapshot, 2, startMs + 2000, 3))

    const pauseBytes = await recorder.exportRecording()
    const pauseRecording = await readCrowdrec(pauseBytes)
    expect(pauseRecording.finalized).toBe(false)
    expect(pauseRecording.snapshotCount).toBe(3)
    expect(pauseRecording.blockCount).toBe(1)

    // Продолжение после экспорта не меняет уже выгруженный файл.
    const pauseCopy = pauseBytes.slice()
    recorder.recordSnapshot(
      makeManualSource(snapshot, 3, startMs + 3000, 4, { vx: 1 }),
    )
    recorder.recordSnapshot(
      makeManualSource(snapshot, 4, startMs + 4000, 5, { vx: 1.5 }),
    )
    recorder.recordSnapshot(
      makeManualSource(snapshot, 5, startMs + 5000, 6, { vx: 2 }),
    )
    const finalBytes = await recorder.finalize(
      makeManualSource(snapshot, 6, startMs + 6000, 7, { vx: 2.5 }),
    )
    expect(pauseBytes).toEqual(pauseCopy)

    const finalRecording = await readCrowdrec(finalBytes)
    expect(finalRecording.finalized).toBe(true)
    expect(finalRecording.snapshotCount).toBe(7)
    expect(finalRecording.blockCount).toBe(3)
    const finalSnapshots = await collectSnapshots(
      finalRecording.snapshotCount,
      (index) => finalRecording.getSnapshot(index),
    )
    expect(finalSnapshots.map((item) => item.modelTimeMs)).toEqual([
      startMs,
      startMs + 1000,
      startMs + 2000,
      startMs + 3000,
      startMs + 4000,
      startMs + 5000,
      startMs + 6000,
    ])
    expect(finalSnapshots.map((item) => item.state.x[0])).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ])
    expect(finalSnapshots[6]!.kind).toBe('final')
    expect(finalSnapshots[0]!.kind).toBe('initial')
    expect(finalSnapshots[1]!.kind).toBe('manual')

    // Повторный экспорт финализированной записи возвращает те же байты.
    expect(await recorder.exportRecording()).toEqual(finalBytes)
    expect(() =>
      recorder.recordSnapshot(
        makeManualSource(snapshot, 7, startMs + 7000, 8),
      ),
    ).toThrow()
  })

  it('поддерживает чтение без строгой проверки блоков и отбрасывает дубли времени', async () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    )
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const recorder = new SimulationRecorder(snapshot, { intervalSeconds: 1 })
    expect(
      recorder.recordSnapshot(makeManualSource(snapshot, 0, startMs, 1)),
    ).toBe(true)
    expect(
      recorder.recordSnapshot(makeManualSource(snapshot, 0, startMs, 9)),
    ).toBe(false)
    expect(
      recorder.recordSnapshot(makeManualSource(snapshot, 1, startMs + 1000, 2)),
    ).toBe(true)
    const bytes = await recorder.finalize()
    const recording = await readCrowdrec(bytes, {
      validateBlocksOnOpen: false,
    })
    expect(recording.snapshotCount).toBe(2)
    expect((await recording.getSnapshot(0)).state.x[0]).toBe(1)
  })

  it('выполняет круглый проход без потерь по точности Float64', async () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    )
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const recorder = new SimulationRecorder(snapshot, { intervalSeconds: 1 })
    const precise = 1 / 3
    recorder.recordSnapshot(
      makeManualSource(snapshot, 0, startMs, precise, {
        y: 2 + 1e-12,
        vx: Math.PI,
        vy: -Math.SQRT2,
        goal: 'room-b',
      }),
    )
    const bytes = await recorder.finalize()
    const recording = await readCrowdrec(bytes)
    const restored = await recording.getSnapshot(0)
    expect(restored.state.x[0]).toBe(precise)
    expect(restored.state.y[0]).toBe(2 + 1e-12)
    expect(restored.state.vx[0]).toBe(Math.PI)
    expect(restored.state.vy[0]).toBe(-Math.SQRT2)
    expect(restored.goalPointIds).toEqual(['room-b'])
    expect(restored.points[1]).toMatchObject({
      pointId: 'room-a',
      capacity: 1,
      occupancy: 0,
      freeCapacity: 1,
      entryQueueLength: 0,
      exitQueueLength: 0,
    })
  })

  it('отклоняет повреждённые, обрезанные и неподдерживаемые файлы', async () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    )
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const recorder = new SimulationRecorder(snapshot, {
      intervalSeconds: 1,
      maxSnapshotsPerBlock: 2,
    })
    for (let index = 0; index < 4; index += 1) {
      recorder.recordSnapshot(
        makeManualSource(snapshot, index, startMs + index * 1000, index + 1),
      )
    }
    const valid = await recorder.finalize()

    const expectCode = async (
      bytes: CrowdrecInput,
      code: string,
      options?: Parameters<typeof readCrowdrec>[1],
    ) => {
      await expect(readCrowdrec(bytes, options)).rejects.toMatchObject({
        name: 'CrowdrecFormatError',
        code,
      })
    }

    const badMagic = valid.slice()
    badMagic[0] = 0
    await expectCode(badMagic, 'INVALID_MAGIC')

    const unsupported = valid.slice()
    const unsupportedView = new DataView(unsupported.buffer)
    unsupportedView.setUint16(8, CROWDREC_FORMAT_VERSION + 1, true)
    await expectCode(unsupported, 'UNSUPPORTED_VERSION')

    const zeroVersion = valid.slice()
    new DataView(zeroVersion.buffer).setUint16(8, 0, true)
    await expectCode(zeroVersion, 'UNSUPPORTED_VERSION')

    const unsupportedFlags = valid.slice()
    new DataView(unsupportedFlags.buffer).setUint16(10, 4, true)
    await expectCode(unsupportedFlags, 'UNSUPPORTED_FLAGS')

    const badHeaderSize = valid.slice()
    new DataView(badHeaderSize.buffer).setUint32(12, 32, true)
    await expectCode(badHeaderSize, 'INVALID_HEADER')

    await expectCode(valid.slice(0, valid.length - 5), 'TRUNCATED')

    const trailing = new Uint8Array(valid.length + 1)
    trailing.set(valid)
    await expectCode(trailing, 'INVALID_SIZES')

    const badMetadata = valid.slice()
    const badMetadataView = new DataView(badMetadata.buffer)
    const metadataOffset = badMetadataView.getUint32(48, true)
    const metadataSize = badMetadataView.getUint32(52, true)
    const metadataMid = metadataOffset + Math.floor(metadataSize / 2)
    badMetadata[metadataMid] = (badMetadata[metadataMid] ?? 0) ^ 0xff
    await expectCode(badMetadata, 'INVALID_METADATA')

    const badDirectorySize = valid.slice()
    const directoryOffset = new DataView(badDirectorySize.buffer).getUint32(
      56,
      true,
    )
    new DataView(badDirectorySize.buffer).setUint32(
      directoryOffset + 32,
      123,
      true,
    )
    await expectCode(badDirectorySize, 'INVALID_SIZES')

    const badBlock = valid.slice()
    const badBlockView = new DataView(badBlock.buffer)
    const firstBlockOffset = badBlockView.getUint32(directoryOffset + 24, true)
    const firstBlockSize = badBlockView.getUint32(directoryOffset + 28, true)
    badBlock[firstBlockOffset + Math.floor(firstBlockSize / 2)] =
      (badBlock[firstBlockOffset + Math.floor(firstBlockSize / 2)] ?? 0) ^ 0x55
    await expectCode(badBlock, 'CORRUPTED_DATA')
    // Ленивый режим отклоняет повреждение при первом обращении к блоку.
    const lazy = await readCrowdrec(badBlock, { validateBlocksOnOpen: false })
    await expect(lazy.getSnapshotAtTime(startMs + 1000)).rejects.toMatchObject({
      name: 'CrowdrecFormatError',
      code: 'CORRUPTED_DATA',
    })

    const badHeaderDirectorySize = valid.slice()
    const badDirectoryView = new DataView(badHeaderDirectorySize.buffer)
    badDirectoryView.setUint32(
      60,
      CROWDREC_HEADER_SIZE + 1,
      true,
    )
    await expectCode(badHeaderDirectorySize, 'INVALID_SIZES')
  })

  it('защищает заголовок от однобитных повреждений и совместимо читает старую версию', async () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    )
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const recorder = new SimulationRecorder(snapshot, {
      intervalSeconds: 1,
      maxSnapshotsPerBlock: 2,
    })
    recorder.recordInitialSnapshot(makeManualSource(snapshot, 0, startMs, 1))
    recorder.recordSnapshot(
      makeManualSource(snapshot, 1, startMs + 1000, 2),
    )
    const valid = await recorder.finalize()
    expect(valid.length).toBeGreaterThan(CROWDREC_HEADER_SIZE)

    for (let byteIndex = 0; byteIndex < CROWDREC_HEADER_SIZE; byteIndex += 1) {
      for (let bit = 0; bit < 8; bit += 1) {
        const corrupted = valid.slice()
        corrupted[byteIndex] = (corrupted[byteIndex] ?? 0) ^ (1 << bit)
        await expect(readCrowdrec(corrupted)).rejects.toMatchObject({
          name: 'CrowdrecFormatError',
        })
      }
    }

    const corruptedFinalizedFlag = valid.slice()
    corruptedFinalizedFlag[10] =
      (corruptedFinalizedFlag[10] ?? 0) ^ 1
    await expect(
      readCrowdrec(corruptedFinalizedFlag),
    ).rejects.toMatchObject({
      name: 'CrowdrecFormatError',
      code: 'INVALID_HEADER',
    })

    const mislabeledOld = valid.slice()
    new DataView(mislabeledOld.buffer).setUint16(8, 1, true)
    await expect(readCrowdrec(mislabeledOld)).rejects.toMatchObject({
      name: 'CrowdrecFormatError',
      code: 'INVALID_HEADER',
    })

    // Конвертируем корректный v2 в эквивалент legacy v1 (64-байтный заголовок,
    // без CRC заголовка) и убеждаемся, что он читается как старая версия.
    const view = new DataView(
      valid.buffer,
      valid.byteOffset,
      valid.byteLength,
    )
    const oldDirectoryOffset = view.getUint32(56, true)
    const directorySize = view.getUint32(60, true)
    const blockCount = view.getUint32(20, true)
    const legacy = new Uint8Array(valid.length - (CROWDREC_HEADER_SIZE - CROWDREC_LEGACY_HEADER_SIZE))
    legacy.set(valid.subarray(0, CROWDREC_LEGACY_HEADER_SIZE), 0)
    legacy.set(
      valid.subarray(CROWDREC_HEADER_SIZE, oldDirectoryOffset),
      CROWDREC_LEGACY_HEADER_SIZE,
    )
    const newDirectoryOffset =
      oldDirectoryOffset - (CROWDREC_HEADER_SIZE - CROWDREC_LEGACY_HEADER_SIZE)
    const legacyView = new DataView(
      legacy.buffer,
      legacy.byteOffset,
      legacy.byteLength,
    )
    legacyView.setUint16(8, CROWDREC_LEGACY_FORMAT_VERSION, true)
    legacyView.setUint32(12, CROWDREC_LEGACY_HEADER_SIZE, true)
    legacyView.setUint32(48, CROWDREC_LEGACY_HEADER_SIZE, true)
    legacyView.setUint32(56, newDirectoryOffset, true)
    for (let blockIndex = 0; blockIndex < blockCount; blockIndex += 1) {
      const sourceBase = oldDirectoryOffset + blockIndex * 36
      const targetBase = newDirectoryOffset + blockIndex * 36
      legacy.set(valid.subarray(sourceBase, sourceBase + 36), targetBase)
      const oldDataOffset = view.getUint32(sourceBase + 24, true)
      legacyView.setUint32(
        targetBase + 24,
        oldDataOffset -
          (CROWDREC_HEADER_SIZE - CROWDREC_LEGACY_HEADER_SIZE),
        true,
      )
    }
    expect(directorySize).toBe(blockCount * 36)
    const legacyRecording = await readCrowdrec(legacy)
    expect(legacyRecording.formatVersion).toBe(
      CROWDREC_LEGACY_FORMAT_VERSION,
    )
    expect(legacyRecording.finalized).toBe(true)
    expect(legacyRecording.snapshotCount).toBe(2)
    expect((await legacyRecording.getSnapshot(1)).state.x[0]).toBe(2)
  })

  it('отклоняет метаданные неверной схемы', async () => {
    const invalidMetadata = new TextEncoder().encode(
      JSON.stringify({ kind: 'crowdrec-metadata', version: 1 }),
    )
    const metadataCompressed = await gzipBytes(invalidMetadata)
    const fakeBlock = await gzipBytes(new Uint8Array(16))
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const bytes = buildCrowdrecBytes({
      finalized: false,
      intervalSeconds: 1,
      periodStartMs: startMs,
      periodEndMs: startMs + 1000,
      metadataCompressed,
      blocks: [
        {
          snapshotStart: 0,
          snapshotCount: 1,
          firstModelTimeMs: startMs,
          lastModelTimeMs: startMs,
          rawSize: 16,
          compressed: fakeBlock,
        },
      ],
    })
    await expect(readCrowdrec(bytes)).rejects.toMatchObject({
      name: 'CrowdrecFormatError',
      code: 'INVALID_METADATA',
    })
  })

  it('перематывает по блокам, кэширует только нужное и восстанавливает выбор агента', async () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    )
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const recorder = new SimulationRecorder(snapshot, {
      intervalSeconds: 1,
      maxSnapshotsPerBlock: 2,
    })
    for (let index = 0; index < 6; index += 1) {
      recorder.recordSnapshot(
        makeManualSource(snapshot, index, startMs + index * 1000, index + 1, {
          occupancyByPoint: { 'room-a': index === 3 ? 1 : 0 },
          active: index === 3 ? 0 : 1,
          ...(index === 3 ? { insidePointIds: ['room-a'] } : {}),
        }),
      )
    }
    const bytes = await recorder.finalize()
    const recording = await readCrowdrec(bytes, { maxCachedBlocks: 1 })
    expect(recording.blockCount).toBe(3)
    expect(recording.firstModelTimeMs).toBe(startMs)
    expect(recording.lastModelTimeMs).toBe(startMs + 5000)
    expect(recording.getStatistics().blocksDecoded).toBe(0)

    const latest = await recording.getSnapshotAtTime(startMs + 5000)
    expect(latest.index).toBe(5)
    expect(latest.state.x[0]).toBe(6)
    expect(recording.getStatistics().blocksDecoded).toBe(1)

    // Повторный запрос в том же блоке не распаковывает его заново.
    const latestAgain = await recording.getSnapshotAtTime(startMs + 4500)
    expect(latestAgain.index).toBe(4)
    expect(latestAgain.state.x[0]).toBe(5)
    expect(recording.getStatistics().blocksDecoded).toBe(1)

    const backwards = await recording.getSnapshotAtTime(startMs + 1500)
    expect(backwards.state.x[0]).toBe(2)
    expect(backwards.index).toBe(1)
    expect(recording.getStatistics().blocksDecoded).toBe(2)

    const middle = await recording.getSnapshotAtTime(startMs + 2500)
    expect(middle.state.x[0]).toBe(3)
    expect(middle.points[1]!.occupancy).toBe(0)
    expect(recording.getStatistics().blocksDecoded).toBe(3)

    const inside = await recording.getSnapshotAtTime(startMs + 3000)
    expect(inside.state.x[0]).toBe(4)
    expect(inside.state.active[0]).toBe(0)
    expect(inside.points[1]!.occupancy).toBe(1)
    expect(inside.points[1]!.freeCapacity).toBe(0)
    expect(inside.insidePointIds[0]).toBe('room-a')

    expect(() =>
      recorder.recordSnapshot(
        makeManualSource(snapshot, 6, startMs + 6000, 7),
      ),
    ).toThrow()

    // Копии снимков не делят изменяемые массивы с внутренним кэшем.
    const first = await recording.getSnapshot(0)
    first.state.x[0] = 100
    expect((await recording.getSnapshot(0)).state.x[0]).toBe(1)
  })

  it('отклоняет запись по наблюдению без captureState до добавления снимков', () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
        settings: { stepFrequencyHz: 10 },
      }),
    )
    const recorder = new SimulationRecorder(snapshot, { intervalSeconds: 1 })
    expect(() => recorder.createStepHook()).toThrow(/captureState/)
    expect(() =>
      recorder.createStepHook({
        captureState: undefined as never,
      }),
    ).toThrow(/captureState/)

    const run = new SimulationRun(snapshot)
    prepare(run)
    const observation = run.step()
    expect(() => recorder.observeStep(observation)).toThrow(/captureState/)
    expect(recorder.snapshotCount).toBe(0)
  })

  it('пишет достоверные очереди помещений через captureState', async () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
        settings: { stepFrequencyHz: 10, seed: 42 },
        members: [1, 2, 3].map((index) => ({
          id: `agent-${index}`,
          fullName: `Агент ${index}`,
          radiusM: 0.25,
          maxSpeedMps: 10,
          accelerationMps2: 20,
        })),
        bindings: [
          { groupId: 'group-1', startPointId: 'start', count: 3 },
        ],
      }),
    )
    const recorder = new SimulationRecorder(snapshot, {
      intervalSeconds: 0.2,
      maxSnapshotsPerBlock: 8,
    })
    let run!: SimulationRun
    const hooks = recorder.createStepHook({
      captureState: () => run.captureStateSnapshot(),
    })
    run = new SimulationRun(snapshot, { hooks })
    prepare(run)
    const expectedPoints = new Map<number, readonly PointLoadState[]>()
    const initial = run.captureStateSnapshot()
    recorder.recordInitialSnapshot(initial)
    expectedPoints.set(initial.step, initial.points)
    while (!run.isCompleted) {
      const before = recorder.snapshotCount
      run.step()
      if (recorder.snapshotCount > before) {
        const state = run.captureStateSnapshot()
        expectedPoints.set(state.step, state.points)
      }
    }
    const recording = await readCrowdrec(await recorder.finalize())
    const snapshots = await collectSnapshots(
      recording.snapshotCount,
      (index) => recording.getSnapshot(index),
    )
    let sawQueue = false
    for (const item of snapshots) {
      const expected = expectedPoints.get(item.step)
      expect(expected).toBeDefined()
      expect(item.points).toEqual(expected)
      for (const point of item.points) {
        if (
          point.entryQueueLength > 0 ||
          point.exitQueueLength > 0
        ) {
          sawQueue = true
        }
      }
    }
    expect(sawQueue).toBe(true)
  })

  it('принимает Blob и не изменяет снимки при чтении', async () => {
    const snapshot = launchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
      }),
    )
    const startMs = tryParseLocalDateTime('2026-05-01T09:00')!
    const recorder = new SimulationRecorder(snapshot, { intervalSeconds: 1 })
    recorder.recordSnapshot(makeManualSource(snapshot, 0, startMs, 1))
    const bytes = await recorder.finalize()
    const recording = await readCrowdrec(new Blob([bytes.slice()]))
    expect(recording.snapshotCount).toBe(1)
    const restored = await recording.getSnapshot(0)
    expect(restored.modelTimeMs).toBe(startMs)
  })
})
