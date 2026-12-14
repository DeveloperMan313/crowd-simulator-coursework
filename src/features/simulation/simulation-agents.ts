import type { Agent, GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import type { ScheduleEntity } from '@/models/schedule'
import { createScheduleAgents } from '@/engine/schedules'

export interface ScheduleMembersInput {
  readonly map: MapEntity | null
  readonly schedule: ScheduleEntity | null
  readonly groups: readonly GroupEntity[]
}

/**
 * Плоский список участников в порядке createScheduleAgents: группы идут в
 * порядке привязок расписания, внутри группы берутся первые N участников.
 * Возвращаются исходные объекты members без обёрток.
 */
export function flattenScheduleAgentMembers({
  map,
  schedule,
  groups,
}: ScheduleMembersInput): readonly Agent[] {
  if (!map || !schedule) return []
  try {
    const scheduleAgents = createScheduleAgents({ map, schedule, groups })
    const membersById = new Map<string, Agent>()
    for (const group of groups) {
      for (const member of group.members) {
        if (!membersById.has(member.id)) membersById.set(member.id, member)
      }
    }
    const members: Agent[] = []
    for (const scheduleAgent of scheduleAgents) {
      const member = membersById.get(scheduleAgent.id)
      if (member) members.push(member)
    }
    return members
  } catch {
    return []
  }
}
