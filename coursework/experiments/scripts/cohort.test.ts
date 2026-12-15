import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  createGroupDocument, createScheduleDocument, parseExchangeDocument, serializeExchangeDocument,
  validateGroupMembership, validateScheduleContext, weekdayFromDate,
} from '../../../src/models'
import { makeCohort } from './cohort'

const root = 'coursework/experiments'
const parsed = parseExchangeDocument(readFileSync(`${root}/maps/guk.json`, 'utf8'))
if (!parsed.ok || parsed.document.kind !== 'map') throw new Error('Нет валидной карты ГУК')
const map = parsed.document.data
const defaults = { count: 174, counter: 50, staggerMinutes: 0 }

it('документы v1 соответствуют базовому запуску, составы различны и обезличены', () => {
  const { groups, schedule } = makeCohort(defaults)
  expect(validateGroupMembership(groups)).toEqual([])
  expect(groups.map(g => g.members.length)).toEqual([...Array(10).fill(29), 150])
  expect(new Set(groups.map(g => JSON.stringify(g.members.map(m => m.maxSpeedMps)))).size).toBe(11)
  expect(groups.flatMap(g => g.members).every(m => /^Студент Номер \d+$/.test(m.fullName))).toBe(true)
  expect(schedule.groupBindings.map(b => b.count)).toEqual([18, 18, 18, 18, 17, 17, 17, 17, 17, 17, 50])
  expect(schedule.experiment).toEqual({ start: '2026-12-16T09:55', end: '2026-12-16T10:25' })
  expect(weekdayFromDate('2026-12-16')).toBe(3)
  const documents = [...groups.map(createGroupDocument), createScheduleDocument(schedule)]
  for (const doc of documents) {
    const dir = `${root}/${doc.kind}s`
    const file = `${dir}/${doc.data.id}.json`
    if (process.env.WRITE_COHORT === '1') {
      mkdirSync(dir, { recursive: true })
      writeFileSync(file, serializeExchangeDocument(doc))
    }
    expect(parseExchangeDocument(readFileSync(file, 'utf8'))).toEqual({ ok: true, document: doc })
  }
  expect(readdirSync(`${root}/groups`).filter(f => f.endsWith('.json')).sort())
    .toEqual(groups.map(g => `${g.id}.json`).sort())
})

it('все 48 вариантов: состав, привязки, правила и перенос только второй пары последних пяти групп', () => {
  for (const count of [87, 174, 290]) {
    for (const counter of [0, 50, 100, 150]) {
      for (const staggerMinutes of [0, 1, 3, 5]) {
        const { groups, schedule } = makeCohort({ count, counter, staggerMinutes })
        expect(validateScheduleContext(schedule, { map, groups })).toEqual([])
        const bindings = schedule.groupBindings
        expect(bindings.map(b => b.groupId)).toEqual(groups.map(g => g.id))
        expect(bindings.length).toBe(counter ? 11 : 10)
        expect(bindings.slice(0, 10).reduce((n, b) => n + b.count, 0)).toBe(count)
        if (counter) expect(bindings[10]?.count).toBe(counter)
        bindings.forEach((b, i) => {
          expect(b.startPointId).toBe(i === 10 ? 'counter-start' : 'staging')
          const records = schedule.records.filter(r => r.groupId === b.groupId)
          expect(records.map(r => r.destinationPointId)).toEqual(i === 10
            ? ['counter-start', 'counter-end'] : ['room-524', 'room-515y'])
          const shift = i >= 5 && i < 10 ? staggerMinutes : 0
          expect(records.map(r => r.interval)).toEqual([
            { start: '08:30', end: '10:00' },
            { start: `10:${10 + shift}`, end: `11:${40 + shift}` },
          ])
          for (const r of records) expect(r.rule).toEqual({ kind: 'date', date: '2026-12-16' })
        })
      }
    }
  }
})

it('отклоняет параметры вне плана', () => {
  for (const invalid of [{ count: 291 }, { counter: -1 }, { staggerMinutes: 0.5 }]) {
    expect(() => makeCohort({ ...defaults, ...invalid })).toThrow(RangeError)
  }
})
