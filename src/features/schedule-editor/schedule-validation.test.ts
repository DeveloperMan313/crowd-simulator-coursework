import { describe, expect, it } from 'vitest'
import {
  GROUP_ID,
  MAP_ID,
  ROOM_POINT_ID,
  START_POINT_ID,
  makeGroup,
  makeMap,
  makeSchedule,
} from '@/test/fixtures'
import {
  analyzeScheduleDraft,
  getScheduleSaveBlockMessage,
  validateScheduleNameInput,
} from './schedule-validation'

describe('проверка черновика расписания', () => {
  it('блокирует сохранение при отсутствующих карте, группе и точках', () => {
    const map = makeMap()
    const group = makeGroup()

    const missingMap = analyzeScheduleDraft(makeSchedule(), {
      map: null,
      groups: [group],
    })
    expect(missingMap.canSave).toBe(false)
    expect(missingMap.unresolvedLinks.map((item) => item.code)).toContain('MISSING_MAP')

    const missingGroup = analyzeScheduleDraft(
      makeSchedule({ groupId: 'missing-group' }),
      { map, groups: [] },
    )
    expect(missingGroup.canSave).toBe(false)
    expect(missingGroup.unresolvedLinks.map((item) => item.code)).toContain(
      'MISSING_GROUP',
    )

    const missingPoints = analyzeScheduleDraft(
      makeSchedule({
        startPointId: 'missing-start',
        destinationPointId: 'missing-room',
      }),
      { map, groups: [group] },
    )
    expect(missingPoints.canSave).toBe(false)
    expect(missingPoints.unresolvedLinks.map((item) => item.code)).toEqual(
      expect.arrayContaining([
        'MISSING_START_POINT',
        'MISSING_DESTINATION_POINT',
      ]),
    )

    const base = makeSchedule()
    const unselected = analyzeScheduleDraft(
      {
        ...base,
        groupBindings: base.groupBindings.map((binding) => ({
          ...binding,
          startPointId: '',
        })),
        records: base.records.map((record) => ({
          ...record,
          destinationPointId: '',
        })),
      },
      { map, groups: [group] },
    )
    expect(unselected.canSave).toBe(false)
    expect(unselected.issues.length).toBeGreaterThan(0)
    expect(getScheduleSaveBlockMessage(unselected)).toContain('заблокировано')
  })

  it('пропускает валидное расписание и сообщает о превышении состава без мутации группы', () => {
    const map = makeMap()
    const group = makeGroup({ memberCount: 2 })
    const schedule = makeSchedule({ count: 5 })
    const before = JSON.stringify(group)
    const analysis = analyzeScheduleDraft(schedule, { map, groups: [group] })
    expect(analysis.canSave).toBe(true)
    expect(analysis.issues).toEqual([])
    expect(
      analysis.diagnostics.some(
        (diagnostic) => diagnostic.code === 'GROUP_COUNT_EXCEEDS_MEMBERS',
      ),
    ).toBe(true)
    expect(JSON.stringify(group)).toBe(before)
  })

  it('находит пересечение ночных интервалов только внутри периода запуска', () => {
    const map = makeMap()
    const group = makeGroup()
    const schedule = makeSchedule({
      experiment: {
        start: '2026-05-01T08:00',
        end: '2026-05-03T12:00',
      },
      records: [
        {
          id: 'night',
          groupId: GROUP_ID,
          destinationPointId: ROOM_POINT_ID,
          interval: { start: '23:30', end: '01:00' },
          rule: { kind: 'date', date: '2026-05-01' },
        },
        {
          id: 'next',
          groupId: GROUP_ID,
          destinationPointId: ROOM_POINT_ID,
          interval: { start: '00:30', end: '02:00' },
          rule: { kind: 'date', date: '2026-05-02' },
        },
      ],
    })

    const inside = analyzeScheduleDraft(schedule, { map, groups: [group] })
    const conflict = inside.diagnostics.find(
      (diagnostic) => diagnostic.code === 'INTERVAL_CONFLICT',
    )
    expect(conflict).toBeDefined()
    expect(conflict?.message).toContain('2026-05-02T00:30')
    expect(inside.canSave).toBe(true)

    const outside = analyzeScheduleDraft(
      { ...schedule, experiment: { start: '2026-05-01T08:00', end: '2026-05-01T20:00' } },
      { map, groups: [group] },
    )
    expect(
      outside.diagnostics.some((diagnostic) => diagnostic.code === 'INTERVAL_CONFLICT'),
    ).toBe(false)
  })

  it('отклоняет выражение с попыткой исполнить произвольный код и сообщает ошибку вычисления', () => {
    const map = makeMap()
    const group = makeGroup()
    let sideEffectCalled = false
    const globalRecord = globalThis as unknown as {
      __scheduleFilterSideEffect?: () => boolean
    }
    globalRecord.__scheduleFilterSideEffect = () => {
      sideEffectCalled = true
      return true
    }
    try {
      const base = makeSchedule()
      const attack = analyzeScheduleDraft(
        {
          ...base,
          records: [
            {
              id: 'attack',
              groupId: GROUP_ID,
              destinationPointId: ROOM_POINT_ID,
              interval: { start: '09:00', end: '10:00' },
              rule: {
                kind: 'filter',
                expression: '__scheduleFilterSideEffect()',
              },
            },
          ],
        },
        { map, groups: [group] },
      )
      expect(sideEffectCalled).toBe(false)
      expect(attack.canSave).toBe(false)
      expect(attack.issues.length).toBeGreaterThan(0)

      const badEvaluation = analyzeScheduleDraft(
        {
          ...base,
          records: [
            {
              id: 'bad-eval',
              groupId: GROUP_ID,
              destinationPointId: ROOM_POINT_ID,
              interval: { start: '09:00', end: '10:00' },
              rule: { kind: 'filter', expression: 'true && 1' },
            },
          ],
        },
        { map, groups: [group] },
      )
      expect(
        badEvaluation.diagnostics.filter(
          (diagnostic) => diagnostic.code === 'FILTER_EVALUATION_ERROR',
        ),
      ).toHaveLength(1)
    } finally {
      delete globalRecord.__scheduleFilterSideEffect
    }
  })

  it('проверяет имя расписания и карту по ID', () => {
    expect(validateScheduleNameInput('  Утро  ')).toEqual({ ok: true, name: 'Утро' })
    expect(validateScheduleNameInput('   ').ok).toBe(false)
    expect(validateScheduleNameInput('x'.repeat(201)).ok).toBe(false)

    const map = makeMap({ id: MAP_ID })
    const group = makeGroup()
    const renamedMap = { ...map, id: 'another-map' }
    const analysis = analyzeScheduleDraft(
      makeSchedule({ mapId: MAP_ID, startPointId: START_POINT_ID }),
      { map: renamedMap, groups: [group] },
    )
    expect(analysis.canSave).toBe(false)
    expect(analysis.unresolvedLinks.map((item) => item.code)).toContain('MISSING_MAP')
  })
})
