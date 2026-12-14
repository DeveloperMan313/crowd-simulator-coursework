import type { Vec2 } from '@/models/common'
import { selectActiveMembers, type GroupEntity } from '@/models/group'
import type { MapEntity, MapPoint } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'

export interface ScheduleAgent {
  readonly index: number
  readonly id: string
  readonly groupId: string
  readonly radiusM: number
  readonly maxSpeedMps: number
  readonly accelerationMps2: number
  readonly startPointId: string
  readonly startPosition: Vec2
}

export interface ScheduleRosterInput {
  readonly map: MapEntity
  readonly schedule: ScheduleEntity
  readonly groups: readonly GroupEntity[]
}

export interface ScheduleInitialAgentArrays {
  readonly count: number
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
  readonly radiusM: Float64Array
  readonly maxSpeedMps: Float64Array
  readonly accelerationMps2: Float64Array
  readonly activeMask: Uint8Array
}

/**
 * Формирует активных агентов расписания: первые N участников каждой группы
 * по сохранённому порядку, в порядке привязок расписания. Все агенты
 * стартуют в позиции стартовой точки своей привязки.
 */
export function createScheduleAgents(input: ScheduleRosterInput): ScheduleAgent[] {
  const { map, schedule, groups } = input
  if (map.id !== schedule.mapId) {
    throw new RangeError(
      `Карта «${map.id}» не соответствует карте расписания «${schedule.mapId}»`,
    )
  }
  const pointsById = new Map<string, MapPoint>(
    map.points.map((point) => [point.id, point]),
  )
  const groupsById = new Map<string, GroupEntity>(
    groups.map((group) => [group.id, group]),
  )
  const recordsByGroup = new Map<string, typeof schedule.records>()
  for (const record of schedule.records) {
    const list = recordsByGroup.get(record.groupId)
    if (list) list.push(record)
    else recordsByGroup.set(record.groupId, [record])
  }

  const agents: ScheduleAgent[] = []
  const seenBindingGroups = new Set<string>()
  const seenAgentIds = new Set<string>()

  for (const binding of schedule.groupBindings) {
    if (seenBindingGroups.has(binding.groupId)) {
      throw new RangeError(
        `Группа «${binding.groupId}» привязана к расписанию повторно`,
      )
    }
    seenBindingGroups.add(binding.groupId)
    const group = groupsById.get(binding.groupId)
    if (!group) {
      throw new RangeError(
        `Группа «${binding.groupId}» из привязки расписания не найдена`,
      )
    }
    const startPoint = pointsById.get(binding.startPointId)
    if (!startPoint) {
      throw new RangeError(
        `Стартовая точка «${binding.startPointId}» не найдена на карте`,
      )
    }
    if (
      !Number.isSafeInteger(binding.count) ||
      binding.count < 1 ||
      binding.count > group.members.length
    ) {
      throw new RangeError(
        `Число активных участников группы «${group.id}» должно быть от 1 до ${group.members.length}`,
      )
    }
    for (const record of recordsByGroup.get(group.id) ?? []) {
      if (!pointsById.has(record.destinationPointId)) {
        throw new RangeError(
          `Точка назначения «${record.destinationPointId}» записи «${record.id}» не найдена на карте`,
        )
      }
    }
    const activeMembers = selectActiveMembers(group, binding.count)
    for (const member of activeMembers) {
      if (seenAgentIds.has(member.id)) {
        throw new RangeError(`Агент «${member.id}» активен в нескольких группах`)
      }
      seenAgentIds.add(member.id)
      agents.push({
        index: agents.length,
        id: member.id,
        groupId: group.id,
        radiusM: member.radiusM,
        maxSpeedMps: member.maxSpeedMps,
        accelerationMps2: member.accelerationMps2,
        startPointId: startPoint.id,
        startPosition: {
          x: startPoint.position.x,
          y: startPoint.position.y,
        },
      })
    }
  }
  return agents
}

/** Начальные SoA-массивы для PhysicsWorld: все агенты в стартовых точках. */
export function createInitialAgentArrays(
  agents: readonly ScheduleAgent[],
): ScheduleInitialAgentArrays {
  const count = agents.length
  const x = new Float64Array(count)
  const y = new Float64Array(count)
  const vx = new Float64Array(count)
  const vy = new Float64Array(count)
  const radiusM = new Float64Array(count)
  const maxSpeedMps = new Float64Array(count)
  const accelerationMps2 = new Float64Array(count)
  const active = new Uint8Array(count)
  agents.forEach((agent, index) => {
    x[index] = agent.startPosition.x
    y[index] = agent.startPosition.y
    radiusM[index] = agent.radiusM
    maxSpeedMps[index] = agent.maxSpeedMps
    accelerationMps2[index] = agent.accelerationMps2
    active[index] = 1
  })
  return {
    count,
    x,
    y,
    vx,
    vy,
    radiusM,
    maxSpeedMps,
    accelerationMps2,
    activeMask: active,
  }
}
