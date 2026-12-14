import type { Agent } from '@/models/group'
import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import type { SimulationFrame } from './snapshot'

export const AGENT_HIT_TOLERANCE_PX = 4
export const POINT_HIT_RADIUS_PX = 10
export const VELOCITY_VECTOR_SECONDS = 1

export interface VelocityArrow {
  readonly start: Vec2
  readonly tip: Vec2
  readonly left: Vec2
  readonly right: Vec2
  readonly lengthM: number
}

export interface RouteLine {
  readonly points: readonly Vec2[]
}


/**
 * Выбор точки карты по мировым координатам через общий контракт камеры.
 * Допуск задан в CSS-пикселях и переводится в метры текущим зумом.
 */
export function pickMapPointAtWorldPoint(
  map: MapEntity | null | undefined,
  world: Vec2,
  zoom: number,
): string | null {
  if (!map) return null
  if (!Number.isFinite(world.x) || !Number.isFinite(world.y)) return null
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const maxDistance = POINT_HIT_RADIUS_PX / safeZoom
  let bestId: string | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const point of map.points) {
    const x = point.position.x
    const y = point.position.y
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const distance = Math.hypot(world.x - x, world.y - y)
    if (distance > maxDistance) continue
    if (distance < bestDistance) {
      bestDistance = distance
      bestId = point.id
    }
  }
  return bestId
}

export function visibleAgentCount(
  agents: readonly Agent[],
  frame: SimulationFrame | null,
): number {
  if (!frame) return 0
  return Math.max(
    0,
    Math.min(
      agents.length,
      frame.count,
      frame.x.length,
      frame.y.length,
      frame.active.length,
    ),
  )
}

export function isAgentActive(frame: SimulationFrame, index: number): boolean {
  if (index < 0 || index >= frame.count || index >= frame.active.length) return false
  return Boolean(frame.active[index])
}

/**
 * Выбор агента по мировым координатам (через общий контракт камеры).
 * Учитываются только активные агенты, присутствующие на карте. При
 * перекрытии выбирается ближайший центр; при равенстве — меньший индекс.
 */
export function pickAgentAtWorldPoint(
  agents: readonly Agent[],
  frame: SimulationFrame | null,
  world: Vec2,
  zoom: number,
): string | null {
  if (!frame) return null
  if (!Number.isFinite(world.x) || !Number.isFinite(world.y)) return null
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const tolerance = AGENT_HIT_TOLERANCE_PX / safeZoom
  const count = visibleAgentCount(agents, frame)
  let bestId: string | null = null
  let bestDistance = Number.POSITIVE_INFINITY

  for (let index = 0; index < count; index += 1) {
    if (!isAgentActive(frame, index)) continue
    const agent = agents[index]!
    const x = frame.x[index]
    const y = frame.y[index]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const radius = agent.radiusM
    if (!Number.isFinite(radius) || radius <= 0) continue
    const dx = world.x! - x!
    const dy = world.y! - y!
    const distance = Math.hypot(dx, dy)
    if (distance > radius + tolerance) continue
    if (distance < bestDistance) {
      bestDistance = distance
      bestId = agent.id
    }
  }

  return bestId
}

/**
 * Вектор скорости в мировых координатах: конец стрелки равен положению
 * плюс скорость за VELOCITY_VECTOR_SECONDS, поэтому длина и направление
 * соответствуют текущей скорости агента.
 */
export function computeVelocityArrow(
  position: Vec2,
  velocity: Vec2,
  zoom: number,
): VelocityArrow | null {
  const { x: px, y: py } = position
  const { x: vx, y: vy } = velocity
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(py) ||
    !Number.isFinite(vx) ||
    !Number.isFinite(vy)
  ) {
    return null
  }
  const lengthM = Math.hypot(vx, vy) * VELOCITY_VECTOR_SECONDS
  if (!Number.isFinite(lengthM) || lengthM <= 1e-9) return null
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const angle = Math.atan2(vy, vx)
  const headLength = Math.min((8 / safeZoom), lengthM * 0.5)
  const spread = Math.PI / 6
  const tip = {
    x: px + vx * VELOCITY_VECTOR_SECONDS,
    y: py + vy * VELOCITY_VECTOR_SECONDS,
  }
  return {
    start: { x: px, y: py },
    tip,
    left: {
      x: tip.x - headLength * Math.cos(angle - spread),
      y: tip.y - headLength * Math.sin(angle - spread),
    },
    right: {
      x: tip.x - headLength * Math.cos(angle + spread),
      y: tip.y - headLength * Math.sin(angle + spread),
    },
    lengthM,
  }
}

export function occupancyRatio(occupancy: number, capacity: number): number {
  if (
    !Number.isFinite(occupancy) ||
    !Number.isFinite(capacity) ||
    capacity <= 0
  ) {
    return 0
  }
  return Math.max(0, Math.min(1, occupancy / capacity))
}

export function formatOccupancy(point: {
  readonly occupancy: number
  readonly capacity: number
}): string {
  const occupancy = Number.isFinite(point.occupancy)
    ? Math.max(0, Math.round(point.occupancy))
    : 0
  const capacity = Number.isFinite(point.capacity)
    ? Math.max(0, Math.round(point.capacity))
    : 0
  return `${occupancy}/${capacity}`
}
