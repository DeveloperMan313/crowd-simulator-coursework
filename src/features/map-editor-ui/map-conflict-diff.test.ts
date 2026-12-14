import { describe, expect, it } from 'vitest'
import { makeMap } from '@/test/fixtures'
import { buildMapConflictDiff } from './map-conflict-diff'

describe('различия версий при конфликте импорта', () => {
  it('показывает совпадение и затем конкретные отличия актуального снимка', () => {
    const existing = makeMap({ id: 'collision' })
    existing.name = 'Одинаковое имя'
    const incoming = structuredClone(existing)
    const identical = buildMapConflictDiff(incoming, existing)
    expect(identical.hasDifferences).toBe(false)
    expect(identical.differences).toEqual([])
    expect(identical.rows.some((row) => row.key === 'map:name' && row.status === 'same')).toBe(
      true,
    )

    const changed = structuredClone(existing)
    changed.bounds.width = 123
    const incomingWithoutPoint = structuredClone(existing)
    incomingWithoutPoint.points = incomingWithoutPoint.points.filter(
      (point) => point.id !== 'point-room',
    )
    const diff = buildMapConflictDiff(incomingWithoutPoint, changed)
    expect(diff.hasDifferences).toBe(true)
    const bounds = diff.differences.find((row) => row.key === 'map:bounds')
    expect(bounds).toMatchObject({ status: 'changed' })
    expect(bounds?.incoming).toContain('100 × 100 м')
    expect(bounds?.existing).toContain('123 × 100 м')
    const removedPoint = diff.differences.find((row) => row.key === 'point:point-room')
    expect(removedPoint).toMatchObject({ status: 'only-existing' })
    expect(removedPoint?.incoming).toBe('—')
    expect(removedPoint?.existing).toContain('Зал')
    expect(diff.differences.some((row) => row.key === 'map:points')).toBe(true)
  })

  it('не теряет точность при малом отличии границ', () => {
    const existing = makeMap({ id: 'precision' })
    existing.bounds.width = 100.0004
    const incoming = makeMap({ id: 'precision' })
    const diff = buildMapConflictDiff(incoming, existing)
    expect(diff.hasDifferences).toBe(true)
    const bounds = diff.differences.find((row) => row.key === 'map:bounds')
    expect(bounds?.status).toBe('changed')
    expect(bounds?.incoming).toContain('100 × 100 м')
    expect(bounds?.existing).toContain('100.0004 × 100 м')
    expect(bounds?.existing).not.toBe(bounds?.incoming)
  })

  it('описывает импорт при отсутствии сохранённой записи', () => {
    const incoming = makeMap({ id: 'fresh' })
    const diff = buildMapConflictDiff(incoming, null)
    expect(diff.existingSummary).toBeNull()
    expect(diff.hasDifferences).toBe(true)
    expect(diff.differences.every((row) => row.status === 'only-incoming')).toBe(true)
  })
})
