import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { createScheduleDocument, serializeExchangeDocument } from '@/models/documents'
import { makeGroup, makeMap, makeSchedule } from '@/test/fixtures'
import { createDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'
import {
  createNewScheduleEntity,
  defaultExperimentPeriod,
  formatScheduleDocument,
  loadStoredScheduleData,
  parseScheduleImportJson,
  scheduleDocumentFileName,
} from './schedule-document-adapter'

const databases: ReturnType<typeof createDatabase>[] = []

afterEach(async () => {
  while (databases.length > 0) {
    const db = databases.pop()!
    try {
      await db.delete()
    } catch {
      db.close()
    }
  }
})

describe('адаптер документов расписания', () => {
  it('создаёт расписание с автоподставленным периодом и проверяет поля', () => {
    const period = defaultExperimentPeriod(new Date(2026, 4, 1, 12, 34))
    expect(period).toEqual({
      start: '2026-05-01T12:34',
      end: '2026-05-02T12:34',
    })

    const created = createNewScheduleEntity(
      { id: 'schedule-new', name: '  Утренний заезд  ', mapId: 'map-1' },
      ['schedule-new'],
    )
    expect(created.ok).toBe(true)
    if (created.ok) {
      expect(created.schedule).toMatchObject({
        id: 'schedule-new',
        name: 'Утренний заезд',
        mapId: 'map-1',
        groupBindings: [],
        records: [],
        settings: { pathTimeMargin: 1.2 },
      })
      expect(created.schedule.experiment.start).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/,
      )
    }

    const generated = createNewScheduleEntity(
      { name: 'Без ID', mapId: 'map-1' },
      ['schedule-existing'],
    )
    expect(generated.ok).toBe(true)
    if (generated.ok) {
      expect(generated.schedule.id).toMatch(/^schedule-/)
      expect(generated.schedule.id).not.toBe('schedule-existing')
    }

    expect(createNewScheduleEntity({ name: 'Плохая', mapId: '' }).ok).toBe(false)
    expect(createNewScheduleEntity({ name: '   ', mapId: 'map-1' }).ok).toBe(false)
  })

  it('формирует версионированный JSON расписания и кодирует имя файла по контракту', () => {
    const schedule = makeSchedule({ id: 'a.b' })
    const formatted = formatScheduleDocument(schedule)
    expect(formatted.ok).toBe(true)
    if (formatted.ok) {
      expect(formatted.fileName).toBe('schedule-a~2Eb.json')
      const parsed = JSON.parse(formatted.json) as {
        kind: string
        version: number
        data: typeof schedule
      }
      expect(parsed.kind).toBe('schedule')
      expect(parsed.version).toBe(1)
      expect(parsed.data).toEqual(schedule)
    }

    expect(scheduleDocumentFileName('schedule-1')).toBe('schedule-schedule-1.json')
    expect(scheduleDocumentFileName('a b')).toBe('schedule-a~20b.json')
    expect(scheduleDocumentFileName('\uFFFD')).toBe('schedule-~EF~BF~BD.json')
    expect(scheduleDocumentFileName('\uD800')).toBe('schedule-~uD800.json')

    const invalid = formatScheduleDocument({
      ...schedule,
      name: '   ',
    })
    expect(invalid.ok).toBe(false)
  })

  it('разбирает только JSON расписания и отклоняет чужие документы', () => {
    const schedule = makeSchedule()
    const json = serializeExchangeDocument(createScheduleDocument(schedule))
    const parsed = parseScheduleImportJson(json)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.document.kind).toBe('schedule')
      expect(parsed.document.data.id).toBe(schedule.id)
    }

    const invalidJson = parseScheduleImportJson('{')
    expect(invalidJson.ok).toBe(false)
    if (!invalidJson.ok) expect(invalidJson.message).toContain('JSON')

    const wrongKind = parseScheduleImportJson(
      JSON.stringify({ kind: 'map', version: 1, data: makeMap() }),
    )
    expect(wrongKind.ok).toBe(false)
    if (!wrongKind.ok) expect(wrongKind.message).toContain('map')

    const unresolved = makeSchedule({
      mapId: 'missing-map',
      groupId: 'missing-group',
      startPointId: 'missing-start',
      destinationPointId: 'missing-room',
    })
    const unresolvedParsed = parseScheduleImportJson(
      serializeExchangeDocument(createScheduleDocument(unresolved)),
    )
    expect(unresolvedParsed.ok).toBe(true)
  })

  it('загружает расписания, карты и группы из IndexedDB вместе с диагностикой', async () => {
    const db = createDatabase(`schedule-adapter-test-${Date.now()}-${Math.random()}`)
    databases.push(db)
    const repo = new LocalRepository(db)
    const map = makeMap()
    const group = makeGroup()
    const schedule = makeSchedule()
    await repo.saveMap(map)
    await repo.saveGroup(group)
    await repo.saveSchedule(schedule)

    const snapshot = await loadStoredScheduleData(repo)
    expect(snapshot.diagnostics).toEqual([])
    expect(snapshot.schedules.map((item) => item.id)).toEqual([schedule.id])
    expect(snapshot.maps.map((item) => item.id)).toEqual([map.id])
    expect(snapshot.groups.map((item) => item.id)).toEqual([group.id])
  })
})
