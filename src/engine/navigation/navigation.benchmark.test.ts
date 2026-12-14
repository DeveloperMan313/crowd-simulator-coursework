import { describe, expect, it } from 'vitest'
import type { MapEntity, MapObstacle, MapPoint } from '@/models/map'
import {
  estimateNavigationMemory,
  prepareNavigation,
  type NavigationProgress,
} from './index'

const benchmarkEnabled = process.env.RUN_NAV_BENCH === '1'

function buildRepresentativeMap(): MapEntity {
  const obstacles: MapObstacle[] = []
  // Длинные перегородки и заполненные препятствия на этаже 100 × 100 м.
  for (let index = 0; index < 8; index += 1) {
    const x = 10 + index * 10
    obstacles.push({
      id: `wall-${index}`,
      name: `wall-${index}`,
      closed: false,
      vertices: [
        { x, y: 10 + (index % 3) * 5 },
        { x, y: 70 + (index % 4) * 5 },
      ],
    })
  }
  for (let index = 0; index < 6; index += 1) {
    const x = 8 + index * 15
    const y = 15 + (index % 3) * 25
    obstacles.push({
      id: `block-${index}`,
      name: `block-${index}`,
      closed: true,
      vertices: [
        { x, y },
        { x: x + 8, y },
        { x: x + 8, y: y + 6 },
        { x, y: y + 6 },
      ],
    })
  }
  const points: MapPoint[] = []
  for (let index = 0; index < 50; index += 1) {
    const column = index % 10
    const row = Math.floor(index / 10)
    points.push({
      id: `point-${index}`,
      name: `point-${index}`,
      position: { x: 2.6 + column * 9.7, y: 3.1 + row * 19.3 },
      room: { capacity: 500, throughput: 2 },
    })
  }
  return {
    id: 'benchmark-map',
    name: 'Representative 100x100',
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    obstacles,
    points,
  }
}

describe.runIf(benchmarkEnabled)('замер подготовки навигации', () => {
  it('100 × 100 м, 50 целей, 10 000 активных участников', () => {
    const map = buildRepresentativeMap()
    const activeParticipants = Array.from({ length: 10_000 }, (_, index) => ({
      radiusM: 0.2 + (index % 16) * 0.01,
    }))
    const goalPointIds = map.points.map((point) => point.id)
    const startedAt = performance.now()
    let progressEvents = 0
    const system = prepareNavigation(
      { map, activeParticipants, goalPointIds },
      {
        onProgress: (_progress: NavigationProgress) => {
          progressEvents += 1
        },
      },
    )
    const elapsedMs = performance.now() - startedAt
    const memory = estimateNavigationMemory(system)
    const sampleStart = performance.now()
    let sampled = 0
    for (let index = 0; index < 10_000; index += 1) {
      const point = map.points[index % map.points.length]!
      const result = system.sampleDirection('point-0', {
        x: point.position.x,
        y: point.position.y,
      })
      if (result.status === 'ok') sampled += 1
    }
    const sampleMs = performance.now() - sampleStart
    process.stdout.write(
      `${JSON.stringify(
        {
          elapsedMs: Math.round(elapsedMs),
          sampleMs: Number(sampleMs.toFixed(2)),
          sampled,
          progressEvents,
          cellCount: system.grid.cellCount,
          readyFields: memory.readyFieldCount,
          unreachableGoals: system.unreachableGoalCount,
          gridBytes: memory.gridBytes,
          fieldBytes: memory.fieldBytes,
          totalBytes: memory.totalBytes,
          preparationWorkspaceBytes: memory.preparationWorkspaceBytes,
        },
        null,
        2,
      )}\n`,
    )
    expect(system.grid.cellCount).toBe(250_000)
    expect(system.fields.size).toBe(50)
    expect(progressEvents).toBeGreaterThan(50)
    expect(memory.bytesPerCellPerField).toBe(1)
  }, 300_000)
})
