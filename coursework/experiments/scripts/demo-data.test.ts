import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createGroupDocument, createMapDocument, createScheduleDocument } from '@/models/documents'
import { createDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'
import { makeGroup, makeMap, makeSchedule } from '@/test/fixtures'
import { importDemo, parseDemo } from './demo-data'
import mapJson from '../maps/guk.json?raw'
import scheduleJson from '../schedules/guk.json?raw'

let repo: LocalRepository
beforeEach(() => {
  repo = new LocalRepository(createDatabase(`demo-test-${crypto.randomUUID()}`))
})
afterEach(() => repo.db.delete())

function example(version = 1, mapId = makeMap().id) {
  return parseDemo(
    JSON.stringify({ ...createMapDocument(makeMap()), version }),
    [JSON.stringify(createGroupDocument(makeGroup()))],
    JSON.stringify(createScheduleDocument(makeSchedule({ mapId }))),
  )
}

it('отклоняет чужую версию и разорванные ссылки', () => {
  expect(() => example(2)).toThrow()
  expect(() => example(1, 'other')).toThrow()
})

it('проверяет комплект ГУК без запуска симуляции', () => {
  const files = import.meta.glob<string>('../groups/*.json', {
    eager: true, query: '?raw', import: 'default',
  })
  const data = parseDemo(mapJson, Object.values(files), scheduleJson)
  expect(data.groups).toHaveLength(11)
  expect(data.schedule.groupBindings.reduce((n, binding) => n + binding.count, 0)).toBe(224)
})

it('добавляет только отсутствующие документы', async () => {
  const data = example()
  expect(await importDemo(repo, data)).toBe(3)
  expect(await importDemo(repo, data)).toBe(0)
  expect(await repo.listGroups()).toEqual(data.groups)
})

it('откатывает весь импорт при конфликте расписания', async () => {
  const user = makeSchedule({ name: 'Моё расписание' })
  await repo.saveSchedule(user)
  await expect(importDemo(repo, example())).rejects.toThrow(user.id)
  expect(await repo.listSchedules()).toEqual([user])
  expect(await repo.listMaps()).toEqual([])
  expect(await repo.listGroups()).toEqual([])
})

it('не присваивает участников другой группы', async () => {
  const user = makeGroup({ id: 'other' })
  await repo.saveGroup(user)
  await expect(importDemo(repo, example())).rejects.toThrow()
  expect(await repo.listGroups()).toEqual([user])
  expect(await repo.listMaps()).toEqual([])
})
