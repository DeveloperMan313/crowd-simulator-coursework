import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import {
  distanceBetweenPoints,
  distanceToObstacle,
  isFinitePoint,
} from '@/engine/geometry'
import type { MapEditorHit } from './types'

/**
 * Поиск объекта под указателем. Приоритет: вершина препятствия, именованная
 * точка, затем препятствие (граница или внутренность замкнутого контура).
 * Точки пересечения контуров не мешают выбору.
 */
export function hitTestMap(
  map: MapEntity,
  world: Vec2,
  toleranceMeters: number,
): MapEditorHit | null {
  if (!isFinitePoint(world)) return null
  const tolerance =
    Number.isFinite(toleranceMeters) && toleranceMeters >= 0 ? toleranceMeters : 0

  let bestVertex: Extract<MapEditorHit, { kind: 'vertex' }> | null = null
  for (const obstacle of map.obstacles) {
    obstacle.vertices.forEach((vertex, vertexIndex) => {
      if (!isFinitePoint(vertex)) return
      const distance = distanceBetweenPoints(world, vertex)
      if (distance > tolerance) return
      if (
        !bestVertex ||
        distance < bestVertex.distance ||
        (distance === bestVertex.distance &&
          (obstacle.id < bestVertex.obstacleId ||
            (obstacle.id === bestVertex.obstacleId && vertexIndex < bestVertex.vertexIndex)))
      ) {
        bestVertex = {
          kind: 'vertex',
          obstacleId: obstacle.id,
          vertexIndex,
          position: { x: vertex.x, y: vertex.y },
          distance,
        }
      }
    })
  }
  if (bestVertex) return bestVertex

  let bestPoint: Extract<MapEditorHit, { kind: 'point' }> | null = null
  for (const point of map.points) {
    if (!isFinitePoint(point.position)) continue
    const distance = distanceBetweenPoints(world, point.position)
    if (distance > tolerance) continue
    if (
      !bestPoint ||
      distance < bestPoint.distance ||
      (distance === bestPoint.distance && point.id < bestPoint.pointId)
    ) {
      bestPoint = {
        kind: 'point',
        pointId: point.id,
        position: { x: point.position.x, y: point.position.y },
        distance,
      }
    }
  }
  if (bestPoint) return bestPoint

  let bestObstacle: Extract<MapEditorHit, { kind: 'obstacle' }> | null = null
  for (const obstacle of map.obstacles) {
    const distance = distanceToObstacle(world, obstacle)
    if (!Number.isFinite(distance) || distance > tolerance) continue
    if (
      !bestObstacle ||
      distance < bestObstacle.distance ||
      (distance === bestObstacle.distance && obstacle.id < bestObstacle.obstacleId)
    ) {
      bestObstacle = { kind: 'obstacle', obstacleId: obstacle.id, distance }
    }
  }
  return bestObstacle
}
