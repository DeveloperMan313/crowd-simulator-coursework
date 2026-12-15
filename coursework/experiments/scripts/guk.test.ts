import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parseExchangeDocument } from '../../../src/models/documents'
import { isPathAllowed, isPositionAllowed, validateMapGeometry } from '../../../src/engine/geometry'
import { prepareNavigation } from '../../../src/engine/navigation'

it('ГУК: импорт, проход диска в обе стороны и встречный поток через контрольное сечение', () => {
  const parsed = parseExchangeDocument(readFileSync('coursework/experiments/maps/guk.json', 'utf8'))
  if (!parsed.ok || parsed.document.kind !== 'map') throw new Error(JSON.stringify(parsed))
  const map = parsed.document.data
  expect(validateMapGeometry(map).valid).toBe(true)
  const zone = JSON.parse(readFileSync('coursework/experiments/maps/guk-zone.json', 'utf8'))
  const section = zone.x + zone.width / 2
  const radiusM = 0.35
  const navigation = prepareNavigation({
    map,
    activeParticipants: [{ radiusM }],
    goalPointIds: map.points.map(p => p.id),
  }, { cellSizeM: 0.2 })
  expect(navigation.unreachableGoalCount).toBe(0)
  for (const point of map.points) expect(isPositionAllowed(map, point.position, radiusM)).toBe(true)
  for (const [from, to] of [
    ['room-524', 'room-515y'],
    ['room-515y', 'room-524'],
    ['counter-start', 'counter-end'],
    ['counter-end', 'counter-start'],
    ['staging', 'room-524'],
  ] as const) {
    const start = map.points.find(p => p.id === from)!.position
    const route = navigation.getRoute(to, start, radiusM)
    console.log(from, to, route.lengthM, route.points)
    expect(route.status).toBe('ok')
    let crossings = 0
    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1]!
      const b = route.points[i]!
      expect(isPathAllowed(map, a, b, radiusM)).toBe(true)
      if ((a.x < section) !== (b.x < section)) {
        const y = a.y + (section - a.x) * (b.y - a.y) / (b.x - a.x)
        expect(y).toBeGreaterThan(zone.y + radiusM)
        expect(y).toBeLessThan(zone.y + zone.height - radiusM)
        crossings++
      }
    }
    expect(crossings).toBe(from === 'staging' ? 0 : 1)
    const goal = map.points.find(p => p.id === to)!.position
    let at = start
    for (let i = 0; i < 5000 && Math.hypot(at.x - goal.x, at.y - goal.y) > radiusM; i++) {
      const sample = navigation.sampleDirection(to, at, radiusM)
      if (sample.status !== 'ok') throw new Error(`${from} → ${to}: ${sample.status}`)
      const next = { x: at.x + sample.direction.x * 0.05, y: at.y + sample.direction.y * 0.05 }
      if (!isPathAllowed(map, at, next, radiusM)) throw new Error(`Блокировка ${from} → ${to}: ${JSON.stringify(at)}`)
      at = next
    }
    expect(Math.hypot(at.x - goal.x, at.y - goal.y)).toBeLessThanOrEqual(radiusM)
  }
}, 30000)
