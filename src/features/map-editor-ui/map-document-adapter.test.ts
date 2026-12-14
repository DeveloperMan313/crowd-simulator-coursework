import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { createMapDocument, serializeExchangeDocument } from '@/models/documents'
import { makeMap } from '@/test/fixtures'
import { createDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'
import {
  createNewMapEntity,
  formatMapDocument,
  loadStoredMaps,
  mapDocumentFileName,
  parseMapImportJson,
} from './map-document-adapter'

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

describe('адаптер документов карты', () => {
  it('создаёт карту только с конечными положительными размерами', () => {
    const created = createNewMapEntity({
      id: 'map-new',
      name: '  Новая карта  ',
      width: 120,
      height: 80,
    })
    expect(created.ok).toBe(true)
    if (created.ok) {
      expect(created.map).toMatchObject({
        id: 'map-new',
        name: 'Новая карта',
        bounds: { x: 0, y: 0, width: 120, height: 80 },
        obstacles: [],
        points: [],
      })
    }

    for (const invalid of [
      { width: 0, height: 80 },
      { width: 100, height: -1 },
      { width: Number.NaN, height: 80 },
      { width: 100, height: Number.POSITIVE_INFINITY },
    ]) {
      const result = createNewMapEntity({ id: 'bad', name: 'Плохая', ...invalid })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.issues.length).toBeGreaterThan(0)
    }

    const noName = createNewMapEntity({ id: 'bad', name: '   ', width: 10, height: 10 })
    expect(noName.ok).toBe(false)
  })

  it('разбирает только JSON карты и сообщает об ошибках формата', () => {
    const map = makeMap()
    const json = serializeExchangeDocument(createMapDocument(map))
    const parsed = parseMapImportJson(json)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.document.kind).toBe('map')
      expect(parsed.document.data.id).toBe(map.id)
    }

    const invalidJson = parseMapImportJson('{')
    expect(invalidJson.ok).toBe(false)
    if (!invalidJson.ok) expect(invalidJson.message).toContain('JSON')

    const groupJson = JSON.stringify({
      kind: 'group',
      version: 1,
      data: { id: 'g', name: 'Группа', members: [] },
    })
    const wrongKind = parseMapImportJson(groupJson)
    expect(wrongKind.ok).toBe(false)
    if (!wrongKind.ok) expect(wrongKind.message).toContain('group')
  })

  it('формирует версионированный JSON карты и читает сохранённые карты', async () => {
    const map = makeMap()
    const formatted = formatMapDocument(map)
    expect(formatted.ok).toBe(true)
    if (formatted.ok) {
      expect(formatted.fileName).toBe('map-map-1.json')
      const parsed = JSON.parse(formatted.json) as {
        kind: string
        version: number
        data: typeof map
      }
      expect(parsed.kind).toBe('map')
      expect(parsed.version).toBe(1)
      expect(parsed.data.bounds).toEqual(map.bounds)
      expect(parsed.data.points.map((point) => point.id)).toEqual(
        map.points.map((point) => point.id),
      )
    }
    expect(mapDocumentFileName('a/b c')).toBe('map-a_b_c.json')

    const db = createDatabase(`map-adapter-test-${Date.now()}-${Math.random()}`)
    databases.push(db)
    const repo = new LocalRepository(db)
    await repo.saveMap(map)
    const snapshot = await loadStoredMaps(repo)
    expect(snapshot.diagnostics).toEqual([])
    expect(snapshot.maps.map((item) => item.id)).toEqual([map.id])
  })
})
