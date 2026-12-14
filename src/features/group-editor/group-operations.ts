import type { Agent, GroupEntity } from '@/models/group'

/** Возвращает копию группы с новым именем, не меняя ID и порядок участников. */
export function setGroupName(group: GroupEntity, name: string): GroupEntity {
  return { ...group, name }
}

/** Добавляет участника в конец упорядоченного состава. */
export function appendMembers(group: GroupEntity, members: readonly Agent[]): GroupEntity {
  if (members.length === 0) return group
  return { ...group, members: [...group.members, ...members.map((member) => ({ ...member }))] }
}

/** Меняет параметры и ФИО участника, сохраняя неизменяемый ID на месте. */
export function replaceMember(
  group: GroupEntity,
  memberId: string,
  next: Omit<Agent, 'id'>,
): GroupEntity {
  let changed = false
  const members = group.members.map((member) => {
    if (member.id !== memberId) return member
    changed = true
    return { ...next, id: member.id }
  })
  return changed ? { ...group, members } : group
}

export function removeMember(group: GroupEntity, memberId: string): GroupEntity {
  const members = group.members.filter((member) => member.id !== memberId)
  if (members.length === group.members.length) return group
  return { ...group, members }
}

export function moveMember(
  group: GroupEntity,
  memberId: string,
  direction: 'up' | 'down',
): GroupEntity {
  const index = group.members.findIndex((member) => member.id === memberId)
  if (index < 0) return group
  const target = direction === 'up' ? index - 1 : index + 1
  if (target < 0 || target >= group.members.length) return group
  const members = [...group.members]
  const current = members[index]!
  const other = members[target]!
  members[index] = other
  members[target] = current
  return { ...group, members }
}

/** Ищет участников группы по ФИО или ID без учёта регистра. */
export function filterMembers(
  group: GroupEntity,
  query: string,
): Array<{ member: Agent; index: number }> {
  const normalized = query.trim().toLocaleLowerCase('ru-RU')
  if (normalized.length === 0) {
    return group.members.map((member, index) => ({ member, index }))
  }
  const result: Array<{ member: Agent; index: number }> = []
  group.members.forEach((member, index) => {
    if (
      member.fullName.toLocaleLowerCase('ru-RU').includes(normalized) ||
      member.id.toLocaleLowerCase('ru-RU').includes(normalized)
    ) {
      result.push({ member, index })
    }
  })
  return result
}

/** Ищет группы по имени или ID без учёта регистра. */
export function filterGroups(groups: readonly GroupEntity[], query: string): GroupEntity[] {
  const normalized = query.trim().toLocaleLowerCase('ru-RU')
  if (normalized.length === 0) return [...groups]
  return groups.filter(
    (group) =>
      group.name.toLocaleLowerCase('ru-RU').includes(normalized) ||
      group.id.toLocaleLowerCase('ru-RU').includes(normalized),
  )
}

/** Собирает все занятые ID агентов из сохранённых групп и текущего черновика. */
export function collectUsedAgentIds(
  groups: readonly GroupEntity[],
  currentDraft: GroupEntity | null,
): Set<string> {
  const ids = new Set<string>()
  for (const group of groups) {
    for (const member of group.members) ids.add(member.id)
  }
  if (currentDraft) {
    for (const member of currentDraft.members) ids.add(member.id)
  }
  return ids
}

/** Проверяет, что ни один агент черновика не принадлежит другой сохранённой группе. */
export function findAgentOwnershipConflicts(
  draft: GroupEntity,
  storedGroups: readonly GroupEntity[],
): Array<{ agentId: string; groupId: string; groupName: string }> {
  const ownedByOther = new Map<string, { groupId: string; groupName: string }>()
  for (const group of storedGroups) {
    if (group.id === draft.id) continue
    for (const member of group.members) {
      ownedByOther.set(member.id, { groupId: group.id, groupName: group.name })
    }
  }
  const conflicts: Array<{ agentId: string; groupId: string; groupName: string }> = []
  const seen = new Set<string>()
  for (const member of draft.members) {
    if (seen.has(member.id)) continue
    seen.add(member.id)
    const owner = ownedByOther.get(member.id)
    if (owner) {
      conflicts.push({ agentId: member.id, groupId: owner.groupId, groupName: owner.groupName })
    }
  }
  return conflicts
}
