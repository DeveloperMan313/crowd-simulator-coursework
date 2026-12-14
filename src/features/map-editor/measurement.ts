import type { Vec2 } from '@/models/common'
import type { MapObstacle } from '@/models/map'
import { distanceBetweenPoints, isFinitePoint } from '@/engine/geometry'
import type { MapEditorSelection, ObstacleDraft } from './types'
import type { MapEntity } from '@/models/map'

export interface ObstacleMeasurement {
  closed: boolean
  /** Длина в метрах: периметр для замкнутого контура, сумма рёбер для открытой ломаной. */
  lengthMeters: number
  edgeLengthsMeters: number[]
}

/**
 * Измеряет ломаную или замкнутый контур в мировых метрах.
 * Результат не зависит от масштаба камеры.
 */
export function measureVertices(
  vertices: readonly Vec2[],
  closed = false,
): ObstacleMeasurement {
  const edgeLengthsMeters: number[] = []
  const edgeCount = closed ? vertices.length : Math.max(0, vertices.length - 1)

  for (let index = 0; index < edgeCount; index += 1) {
    const start = vertices[index]!
    const end = closed ? vertices[(index + 1) % vertices.length]! : vertices[index + 1]!
    if (!isFinitePoint(start) || !isFinitePoint(end)) {
      return { closed, lengthMeters: Number.NaN, edgeLengthsMeters: [Number.NaN] }
    }
    edgeLengthsMeters.push(distanceBetweenPoints(start, end))
  }

  const lengthMeters = edgeLengthsMeters.reduce((sum, value) => sum + value, 0)
  return { closed, lengthMeters, edgeLengthsMeters }
}

export function measureObstacle(obstacle: Pick<MapObstacle, 'closed' | 'vertices'>): ObstacleMeasurement {
  return measureVertices(obstacle.vertices, obstacle.closed)
}

/**
 * Длина черновика препятствия. Если передан курсор, последнее ребро
 * прокладывается от последней вершины к курсору; для замкнутого черновика
 * учитывается замыкание последней точки на первую.
 */
export function measureDraft(
  draft: Pick<ObstacleDraft, 'closed' | 'vertices'>,
  cursor?: Vec2 | null,
): ObstacleMeasurement {
  const vertices = cursor && isFinitePoint(cursor) ? [...draft.vertices, cursor] : draft.vertices
  return measureVertices(vertices, draft.closed)
}

/** Длина выбранного препятствия; для точки и пустого выбора — null. */
export function measureSelection(
  map: MapEntity | null,
  selection: MapEditorSelection | null,
): ObstacleMeasurement | null {
  if (!map || !selection || selection.kind !== 'obstacle') return null
  const obstacle = map.obstacles.find((item) => item.id === selection.obstacleId)
  return obstacle ? measureObstacle(obstacle) : null
}
