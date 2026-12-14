import { describe, expect, it } from 'vitest'
import { makeGroup, makeMap } from '@/test/fixtures'
import {
  createNewGroupEntity,
  formatGroupDocument,
  groupDocumentFileName,
  parseGroupImportJson,
} from './group-document-adapter'

describe('документ группы', () => {
  it('создаёт группу с пустым составом и проверяет имя', () => {
    const created = createNewGroupEntity({ name: '  Студенты  ' }, ['group-existing'])
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect(created.group.name).toBe('Студенты')
    expect(created.group.id).not.toBe('group-existing')
    expect(created.group.members).toEqual([])

    const invalid = createNewGroupEntity({ name: '   ' })
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) {
      expect(invalid.issues.some((issue) => issue.path === 'name')).toBe(true)
    }
  })

  it('сериализует версионированный JSON с сохранением ID и порядка состава', () => {
    const group = makeGroup({ memberIds: ['c', 'a', 'b'] })
    const formatted = formatGroupDocument(group)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return
    const parsed = JSON.parse(formatted.json) as {
      kind: string
      version: number
      data: typeof group
    }
    expect(parsed.kind).toBe('group')
    expect(parsed.version).toBe(1)
    expect(parsed.data.id).toBe(group.id)
    expect(parsed.data.members.map((member) => member.id)).toEqual(['c', 'a', 'b'])
    expect(formatted.fileName).toBe(`group-${group.id}.json`)
  })

  it('кодирует ID в имени файла по правилам версии 1', () => {
    expect(groupDocumentFileName('a.b')).toBe('group-a~2Eb.json')
    expect(groupDocumentFileName('\uD800')).toBe('group-~uD800.json')
    expect(groupDocumentFileName('\uFFFD')).toBe('group-~EF~BF~BD.json')
  })

  it('разбирает только документ kind=group и отклоняет чужие типы и версии', () => {
    const group = makeGroup()
    const formatted = formatGroupDocument(group)
    expect(formatted.ok).toBe(true)
    if (!formatted.ok) return
    const parsed = parseGroupImportJson(formatted.json)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.document.data.id).toBe(group.id)

    expect(parseGroupImportJson('{').ok).toBe(false)
    const wrongKind = parseGroupImportJson(
      JSON.stringify({ kind: 'map', version: 1, data: makeMap() }),
    )
    expect(wrongKind.ok).toBe(false)
    if (!wrongKind.ok) expect(wrongKind.message).toContain('kind: "group"')

    const wrongVersion = parseGroupImportJson(
      JSON.stringify({ kind: 'group', version: 2, data: group }),
    )
    expect(wrongVersion.ok).toBe(false)
  })
})
