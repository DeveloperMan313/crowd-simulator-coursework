import { validateSimulationLaunch } from '@/engine/core'
import { parseExchangeDocument, type ExchangeDocument } from '@/models/documents'
import { validateGroupMembership } from '@/models/validation'
import type { LocalRepository } from '@/storage/repository'

function read<K extends 'map' | 'group' | 'schedule'>(kind: K, json: string) {
  const parsed = parseExchangeDocument(json)
  if (!parsed.ok) throw new Error(parsed.error.message)
  if (parsed.document.kind !== kind || parsed.document.version !== 1) {
    throw new Error(`Ожидался документ ${kind} версии 1`)
  }
  return parsed.document.data as Extract<ExchangeDocument, { kind: K }>['data']
}

export function parseDemo(mapJson: string, groupFiles: string[], scheduleJson: string) {
  const map = read('map', mapJson)
  const groups = groupFiles.map(json => read('group', json))
  const schedule = read('schedule', scheduleJson)
  if (!groups.length || new Set(groups.map(group => group.id)).size !== groups.length) {
    throw new Error('Нет групп или повторяются их идентификаторы')
  }
  const input = { map, groups, schedule }
  const validation = validateSimulationLaunch(input)
  if (!validation.ready) {
    throw new Error([...validation.issues, ...validation.diagnostics].map(d => d.message).join('; '))
  }
  return input
}

export type Demo = ReturnType<typeof parseDemo>

// И документы, и результаты чтения репозитория нормализованы одними Zod-схемами.
function missing(existing: unknown, incoming: { id: string }) {
  if (existing === undefined) return true
  if (JSON.stringify(existing) !== JSON.stringify(incoming)) {
    throw new Error(`ID «${incoming.id}» уже занят другой записью`)
  }
  return false
}

export async function importDemo(repo: LocalRepository, { map, groups, schedule }: Demo) {
  const { db } = repo
  return db.transaction('rw', db.maps, db.groups, db.schedules, async () => {
    const stored = await repo.listGroups()
    const byId = new Map(stored.map(group => [group.id, group]))
    const additions = groups.filter(group => missing(byId.get(group.id), group))
    const conflict = validateGroupMembership([...stored, ...additions])[0]
    if (conflict) throw new Error(conflict.message)

    let added = additions.length
    if (missing(await repo.getMap(map.id), map)) {
      await repo.saveMap(map)
      added++
    }
    for (const group of additions) await repo.saveGroup(group)
    if (missing(await repo.getSchedule(schedule.id), schedule)) {
      await repo.saveSchedule(schedule)
      added++
    }
    return added
  })
}
