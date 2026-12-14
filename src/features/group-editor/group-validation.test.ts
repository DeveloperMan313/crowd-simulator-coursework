import { describe, expect, it } from 'vitest'
import { makeAgent, makeGroup } from '@/test/fixtures'
import {
  appendMembers,
  collectUsedAgentIds,
  filterGroups,
  filterMembers,
  findAgentOwnershipConflicts,
  moveMember,
  removeMember,
  replaceMember,
  setGroupName,
} from './group-operations'
import {
  memberToFormValues,
  validateGroupNameInput,
  validateMemberForm,
} from './group-validation'

describe('валидация и операции групп', () => {
  it('принимает ручные параметры вне диапазонов генерации, но отклоняет нечисловые и неположительные', () => {
    const accepted = validateMemberForm({
      fullName: '  Петрова Анна Сергеевна  ',
      radiusM: '2.5',
      maxSpeedMps: '0.05',
      accelerationMps2: '7',
    })
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      expect(accepted.member).toEqual({
        fullName: 'Петрова Анна Сергеевна',
        radiusM: 2.5,
        maxSpeedMps: 0.05,
        accelerationMps2: 7,
      })
    }

    for (const bad of [
      { fullName: '   ', radiusM: '0.25', maxSpeedMps: '1.4', accelerationMps2: '1.5' },
      { fullName: 'Иван', radiusM: '0', maxSpeedMps: '1.4', accelerationMps2: '1.5' },
      { fullName: 'Иван', radiusM: 'NaN', maxSpeedMps: '1.4', accelerationMps2: '1.5' },
      { fullName: 'Иван', radiusM: '0.25', maxSpeedMps: '-1', accelerationMps2: '1.5' },
      { fullName: 'Иван', radiusM: '0.25', maxSpeedMps: '1.4', accelerationMps2: 'Infinity' },
      { fullName: 'Иван', radiusM: '0.25', maxSpeedMps: '1.4', accelerationMps2: '' },
    ]) {
      const result = validateMemberForm(bad)
      expect(result.ok).toBe(false)
    }
  })

  it('валидирует имя группы и отображает участника в форму', () => {
    expect(validateGroupNameInput('  Посетители  ')).toEqual({
      ok: true,
      name: 'Посетители',
    })
    expect(validateGroupNameInput('   ').ok).toBe(false)
    expect(validateGroupNameInput('x'.repeat(201)).ok).toBe(false)
    expect(memberToFormValues(makeAgent('agent-1'))).toEqual({
      fullName: 'Иванов Иван Иванович',
      radiusM: '0.25',
      maxSpeedMps: '1.4',
      accelerationMps2: '1.5',
    })
  })

  it('сохраняет ID и порядок при правке, перемещении, добавлении и удалении', () => {
    const group = makeGroup({ memberIds: ['a', 'b', 'c'] })
    const renamed = setGroupName(group, 'Новое имя')
    expect(renamed.id).toBe(group.id)
    expect(renamed.members.map((member) => member.id)).toEqual(['a', 'b', 'c'])

    const edited = replaceMember(group, 'b', {
      fullName: 'Сидорова Мария Петровна',
      radiusM: 0.3,
      maxSpeedMps: 1.7,
      accelerationMps2: 2.2,
    })
    expect(edited.members[1]).toEqual({
      id: 'b',
      fullName: 'Сидорова Мария Петровна',
      radiusM: 0.3,
      maxSpeedMps: 1.7,
      accelerationMps2: 2.2,
    })

    const appended = appendMembers(group, [makeAgent('d', 'Новиков Пётр Ильич')])
    expect(appended.members.map((member) => member.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(appended.members[3]?.fullName).toBe('Новиков Пётр Ильич')

    const movedUp = moveMember(group, 'c', 'up')
    expect(movedUp.members.map((member) => member.id)).toEqual(['a', 'c', 'b'])
    const movedDown = moveMember(group, 'a', 'down')
    expect(movedDown.members.map((member) => member.id)).toEqual(['b', 'a', 'c'])
    expect(moveMember(group, 'a', 'up')).toBe(group)

    const removed = removeMember(group, 'b')
    expect(removed.members.map((member) => member.id)).toEqual(['a', 'c'])
  })

  it('ищет участников и группы без учёта регистра и проверяет принадлежность агенту одной группы', () => {
    const group = makeGroup({ memberIds: ['agent-1', 'agent-2'] })
    expect(filterMembers(group, 'agent-2').map((entry) => entry.index)).toEqual([1])
    expect(filterMembers(group, 'иванов').length).toBe(2)

    const second = makeGroup({ id: 'group-2', name: 'Сотрудники', memberIds: ['agent-3'] })
    expect(filterGroups([group, second], 'сотр').map((item) => item.id)).toEqual(['group-2'])
    expect(filterGroups([group, second], 'group-1').map((item) => item.id)).toEqual(['group-1'])

    const duplicate = makeGroup({ id: 'group-3', memberIds: ['agent-1'] })
    expect(findAgentOwnershipConflicts(duplicate, [group, second])).toEqual([
      { agentId: 'agent-1', groupId: 'group-1', groupName: 'Посетители' },
    ])
    expect(findAgentOwnershipConflicts(group, [group, second])).toEqual([])
    const used = collectUsedAgentIds([group], duplicate)
    expect(used.has('agent-1')).toBe(true)
    expect(used.has('agent-3')).toBe(false)
  })
})
