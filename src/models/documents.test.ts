import { describe, expect, it } from 'vitest'
import {
  DOCUMENT_VERSION,
  createAnalyticsDocument,
  createGroupDocument,
  createMapDocument,
  createScheduleDocument,
  parseExchangeDocument,
  serializeExchangeDocument,
} from './documents'
import { makeAnalytics, makeGroup, makeMap, makeSchedule } from '@/test/fixtures'

describe('версионированные JSON-документы', () => {
  it('сериализует и повторно разбирает карту, группу, расписание и аналитику отдельными файлами', () => {
    const map = makeMap()
    const group = makeGroup()
    const schedule = makeSchedule()
    const analytics = makeAnalytics()

    const documents = [
      createMapDocument(map),
      createGroupDocument(group),
      createScheduleDocument(schedule),
      createAnalyticsDocument(analytics),
    ]

    for (const document of documents) {
      const json = serializeExchangeDocument(document)
      const raw = JSON.parse(json) as Record<string, unknown>
      expect(Object.keys(raw).sort()).toEqual(['data', 'kind', 'version'])
      expect(raw.kind).toBe(document.kind)
      expect(raw.version).toBe(DOCUMENT_VERSION)

      const parsed = parseExchangeDocument(json)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) {
        expect(parsed.document).toEqual(document)
      }
    }

    const parsedGroup = parseExchangeDocument(serializeExchangeDocument(createGroupDocument(group)))
    expect(parsedGroup.ok).toBe(true)
    if (parsedGroup.ok && parsedGroup.document.kind === 'group') {
      expect(parsedGroup.document.data.id).toBe(group.id)
      expect(parsedGroup.document.data.members.map((member) => member.id)).toEqual([
        'agent-1',
        'agent-2',
        'agent-3',
      ])
    }
  })

  it('отклоняет неизвестную версию с понятной ошибкой до проверки data', () => {
    const parsed = parseExchangeDocument(
      JSON.stringify({ kind: 'map', version: 2, data: { id: 'future' } }),
    )
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.error.code).toBe('UNSUPPORTED_VERSION')
      expect(parsed.error.message).toContain('версия 1')
      expect(parsed.error.message).toContain('Миграции')
    }

    const missingVersion = parseExchangeDocument({ kind: 'group', data: {} })
    expect(missingVersion.ok).toBe(false)
    if (!missingVersion.ok) {
      expect(missingVersion.error.code).toBe('UNSUPPORTED_VERSION')
    }
  })

  it('различает битый JSON, неизвестный тип и неверный формат', () => {
    const invalidJson = parseExchangeDocument('{')
    expect(invalidJson.ok).toBe(false)
    if (!invalidJson.ok) expect(invalidJson.error.code).toBe('INVALID_JSON')

    const unknownKind = parseExchangeDocument({ kind: 'recording', version: 1, data: {} })
    expect(unknownKind.ok).toBe(false)
    if (!unknownKind.ok) expect(unknownKind.error.code).toBe('UNSUPPORTED_KIND')

    const invalidMap = parseExchangeDocument({
      kind: 'map',
      version: 1,
      data: { id: 'map-1', name: 'Карта', bounds: { x: 0, y: 0, width: 10, height: 10 } },
    })
    expect(invalidMap.ok).toBe(false)
    if (!invalidMap.ok) {
      expect(invalidMap.error.code).toBe('INVALID_FORMAT')
      expect(invalidMap.error.issues?.some((issue) => issue.path === 'obstacles')).toBe(true)
      expect(invalidMap.error.issues?.some((issue) => issue.path === 'points')).toBe(true)
    }

    const unknownField = parseExchangeDocument({
      kind: 'analytics',
      version: 1,
      data: { ...makeAnalytics(), timeSeries: [] },
    })
    expect(unknownField.ok).toBe(false)
    if (!unknownField.ok) {
      expect(unknownField.error.code).toBe('INVALID_FORMAT')
      expect(unknownField.error.issues?.some((issue) => issue.message.includes('Unrecognized'))).toBe(
        true,
      )
    }
  })

  it('отклоняет некорректные календарные значения как INVALID_FORMAT, не выбрасывая RangeError', () => {
    const badScheduleDate = makeSchedule()
    badScheduleDate.experiment.start = '2026-02-30T10:00'
    const parsedDate = parseExchangeDocument({
      kind: 'schedule',
      version: 1,
      data: badScheduleDate,
    })
    expect(parsedDate.ok).toBe(false)
    if (!parsedDate.ok) {
      expect(parsedDate.error.code).toBe('INVALID_FORMAT')
      expect(parsedDate.error.issues?.some((issue) => issue.path === 'experiment.start')).toBe(true)
    }

    const badScheduleTime = makeSchedule()
    badScheduleTime.records[0]!.interval.start = '25:00'
    const parsedTime = parseExchangeDocument({
      kind: 'schedule',
      version: 1,
      data: badScheduleTime,
    })
    expect(parsedTime.ok).toBe(false)
    if (!parsedTime.ok) {
      expect(parsedTime.error.code).toBe('INVALID_FORMAT')
      expect(
        parsedTime.error.issues?.some((issue) => issue.path === 'records.0.interval.start'),
      ).toBe(true)
    }

    const badAnalytics = makeAnalytics()
    badAnalytics.zones[0]!.observationWindow.from = '2026-02-30T10:00'
    const parsedAnalytics = parseExchangeDocument({
      kind: 'analytics',
      version: 1,
      data: badAnalytics,
    })
    expect(parsedAnalytics.ok).toBe(false)
    if (!parsedAnalytics.ok) {
      expect(parsedAnalytics.error.code).toBe('INVALID_FORMAT')
      expect(
        parsedAnalytics.error.issues?.some(
          (issue) => issue.path === 'zones.0.observationWindow.from',
        ),
      ).toBe(true)
    }
  })

  it('отклоняет противоречивые агрегаты аналитики без потери допустимых отчётов', () => {
    const analytics = makeAnalytics()
    analytics.zones[0]!.metrics = {
      ...analytics.zones[0]!.metrics,
      completedVisits: 3,
      completedVisitDurationsS: [],
      entrances: 0,
      exits: 0,
    }
    const parsed = parseExchangeDocument({
      kind: 'analytics',
      version: 1,
      data: analytics,
    })
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.error.code).toBe('INVALID_FORMAT')
      expect(
        parsed.error.issues?.some((issue) => issue.path === 'zones.0.metrics.completedVisitDurationsS'),
      ).toBe(true)
    }
  })

  it('заполняет значения помещения по умолчанию только при разборе и сохраняет ID и порядок состава', () => {
    const group = makeGroup()
    const parsed = parseExchangeDocument(serializeExchangeDocument(createGroupDocument(group)))
    expect(parsed.ok).toBe(true)
    if (parsed.ok && parsed.document.kind === 'group') {
      expect(parsed.document.data.members.map((member) => member.id)).toEqual(
        group.members.map((member) => member.id),
      )
    }

    const mapWithoutRoom = makeMap()
    delete (mapWithoutRoom.points[0] as Partial<(typeof mapWithoutRoom.points)[number]>).room
    const parsedMap = parseExchangeDocument({
      kind: 'map',
      version: 1,
      data: mapWithoutRoom,
    })
    expect(parsedMap.ok).toBe(true)
    if (parsedMap.ok && parsedMap.document.kind === 'map') {
      expect(parsedMap.document.data.points[0]?.room).toEqual({ capacity: 500, throughput: 2 })
    }
  })
})
