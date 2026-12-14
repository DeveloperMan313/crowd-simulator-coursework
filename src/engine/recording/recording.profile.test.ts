import { describe, expect, it } from 'vitest'
import {
  createSimulationLaunchSnapshot,
  SimulationRun,
} from '@/engine/core'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { CROWDREC_HEADER_SIZE, SimulationRecorder, readCrowdrec } from './index'

describe('профиль контрольной записи', () => {
  it('малый реальный запуск: интервалы, размер и чтение', async () => {
    const launchResult = createSimulationLaunchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
        settings: { stepFrequencyHz: 2, seed: 42 },
      }),
    )
    expect(launchResult.ok).toBe(true)
    if (!launchResult.ok) return
    const launch = launchResult.snapshot
    const recorder = new SimulationRecorder(launch, {
      intervalSeconds: 1.25,
    })
    let run!: SimulationRun
    const hooks = recorder.createStepHook({
      captureState: () => run.captureStateSnapshot(),
    })
    run = new SimulationRun(launch, { hooks })
    for (const _ of run.prepare()) {
      // Подготовка нужна до снятия начального состояния.
    }
    recorder.recordInitialSnapshot(run.captureStateSnapshot())
    while (!run.isCompleted) run.step()
    const bytes = await recorder.finalize(run.captureStateSnapshot())
    const recording = await readCrowdrec(bytes)
    expect(recording.snapshotCount).toBe(recorder.snapshotCount)
    expect(recording.snapshotCount).toBeGreaterThan(40)
    expect(recording.finalized).toBe(true)
    // Метаданные и каждый блок сжаты gzip-потоками.
    expect(Array.from(bytes.subarray(CROWDREC_HEADER_SIZE, CROWDREC_HEADER_SIZE + 2))).toEqual([
      0x1f, 0x8b,
    ])
    expect(bytes.length).toBeLessThan(100_000)
    console.info(
      `Контрольная запись: ${recording.snapshotCount} снимков, ${recording.blockCount} блоков, ${bytes.length} байт`,
    )
  })
})
