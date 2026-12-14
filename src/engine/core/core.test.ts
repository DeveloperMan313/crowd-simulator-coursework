import { describe, expect, it } from 'vitest'
import type { SimulationLaunchInput } from './types'
import {
  createSimulationLaunchSnapshot,
  validateSimulationLaunch,
} from './launch'
import {
  makeSmallLaunchInput,
  makeSmallSchedule,
  makeStartMap,
  makeSmallGroup,
} from './test-scene'

describe('проверка и снимок запуска', () => {
  it('фиксирует неизменяемый снимок и применяет значения по умолчанию', () => {
    const input = makeSmallLaunchInput()
    const first = createSimulationLaunchSnapshot(input)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const snapshot = first.snapshot

    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot.map)).toBe(true)
    expect(Object.isFrozen(snapshot.map.bounds)).toBe(true)
    expect(Object.isFrozen(snapshot.groups)).toBe(true)
    expect(Object.isFrozen(snapshot.groups[0]?.members[0])).toBe(true)
    expect(Object.isFrozen(snapshot.schedule.records)).toBe(true)
    expect(() => {
      ;(snapshot.map.bounds as { width: number }).width = 99
    }).toThrow(TypeError)

    expect(snapshot.appliedSettings).toEqual({
      seed: 0,
      stepFrequencyHz: 30,
      stepSeconds: 1 / 30,
      cellSizeM: 0.2,
      neighborRadiusM: 2,
      neighborAngleDeg: 30,
      followWeight: 1,
      separationWeight: 1,
      overlapToleranceM: 0.02,
      collisionIterations: 3,
      pathTimeMargin: 1.2,
      roomCapacity: 500,
      roomThroughput: 2,
    })
    expect(snapshot.renderEnabled).toBe(true)
    expect(snapshot.period).toEqual(input.schedule.experiment)
    // Снимок не связан с исходными объектами.
    const inputPoint = input.map.points[0]!
    expect(inputPoint.room.capacity).toBe(500)
  })

  it('не отправляет запуск без групп и сообщает недостающие ID', () => {
    const input = makeSmallLaunchInput()
    const withoutGroups: SimulationLaunchInput = { ...input, groups: [] }
    const validation = validateSimulationLaunch(withoutGroups)
    expect(validation.ready).toBe(false)
    expect(validation.missingGroupIds).toEqual(['group-1'])
    expect(
      validation.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === 'MISSING_GROUP' &&
          diagnostic.referenceId === 'group-1',
      ),
    ).toBe(true)
    const result = createSimulationLaunchSnapshot(withoutGroups)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.validation.ready).toBe(false)
      expect(result.validation.missingGroupIds).toEqual(['group-1'])
    }
  })

  it('отклоняет некорректные параметры модели и пустое расписание', () => {
    const base = makeSmallLaunchInput()
    const invalidSettings = validateSimulationLaunch({
      ...base,
      settings: {
        stepFrequencyHz: 0,
        neighborAngleDeg: 180,
        collisionIterations: 0,
      },
    })
    expect(invalidSettings.ready).toBe(false)
    expect(
      invalidSettings.issues.filter((issue) => issue.code === 'INVALID_SETTINGS')
        .length,
    ).toBeGreaterThanOrEqual(3)

    const emptySchedule = validateSimulationLaunch({
      ...base,
      schedule: {
        ...base.schedule,
        groupBindings: [],
        records: [],
      },
    })
    expect(emptySchedule.ready).toBe(false)
    expect(
      emptySchedule.issues.some((issue) => issue.code === 'NO_ACTIVE_AGENTS'),
    ).toBe(true)
  })

  it('отклоняет settings: null структурированно, без TypeError', () => {
    const input = makeSmallLaunchInput()
    const malformed = {
      ...input,
      settings: null,
    } as unknown as SimulationLaunchInput
    expect(() => validateSimulationLaunch(malformed)).not.toThrow()
    const validation = validateSimulationLaunch(malformed)
    expect(validation.ready).toBe(false)
    expect(
      validation.issues.some(
        (issue) =>
          issue.code === 'INVALID_SETTINGS' && issue.field === 'settings',
      ),
    ).toBe(true)
    const result = createSimulationLaunchSnapshot(malformed)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.validation.ready).toBe(false)
      expect(
        result.validation.issues.some(
          (issue) => issue.code === 'INVALID_SETTINGS',
        ),
      ).toBe(true)
    }
  })

  it('берёт запас пути из расписания, а явная правка действует только на запуск', () => {
    const input = makeSmallLaunchInput()
    const snapshot = createSimulationLaunchSnapshot({
      ...input,
      period: {
        start: '2026-05-01T09:10',
        end: '2026-05-01T09:12',
      },
    })
    expect(snapshot.ok).toBe(true)
    if (snapshot.ok) {
      expect(snapshot.snapshot.period).toEqual({
        start: '2026-05-01T09:10',
        end: '2026-05-01T09:12',
      })
      expect(snapshot.snapshot.appliedSettings.pathTimeMargin).toBe(1.2)
      expect(snapshot.snapshot.schedule.experiment).toEqual(
        input.schedule.experiment,
      )
    }

    const customSchedule = makeSmallSchedule()
    customSchedule.settings = { pathTimeMargin: 1.7 }
    const overridden = createSimulationLaunchSnapshot({
      ...input,
      schedule: customSchedule,
      settings: { pathTimeMargin: 2, seed: 42 },
    })
    expect(overridden.ok).toBe(true)
    if (overridden.ok) {
      expect(overridden.snapshot.appliedSettings.pathTimeMargin).toBe(2)
      expect(overridden.snapshot.appliedSettings.seed).toBe(42)
      expect(overridden.snapshot.schedule.settings.pathTimeMargin).toBe(1.7)
    }

    const fromSchedule = createSimulationLaunchSnapshot({
      ...input,
      schedule: customSchedule,
    })
    expect(fromSchedule.ok).toBe(true)
    if (fromSchedule.ok) {
      expect(fromSchedule.snapshot.appliedSettings.pathTimeMargin).toBe(1.7)
    }
  })

  it('не переопределяет настройки помещений конкретных точек глобальными значениями', () => {
    const input = makeSmallLaunchInput({
      settings: { roomCapacity: 50, roomThroughput: 9 },
    })
    const result = createSimulationLaunchSnapshot(input)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const mapPoint = result.snapshot.map.points.find(
      (point) => point.id === 'room-a',
    )
    expect(mapPoint?.room).toEqual({ capacity: 1, throughput: 2 })
    expect(result.snapshot.appliedSettings.roomCapacity).toBe(50)
    expect(result.snapshot.appliedSettings.roomThroughput).toBe(9)
  })

  it('сохраняет renderEnabled=false и находит конфликты периода', () => {
    const base = makeSmallLaunchInput()
    const hidden = createSimulationLaunchSnapshot({
      ...base,
      renderEnabled: false,
      settings: { seed: 7 },
    })
    expect(hidden.ok).toBe(true)
    if (hidden.ok) {
      expect(hidden.snapshot.renderEnabled).toBe(false)
      expect(hidden.snapshot.appliedSettings.seed).toBe(7)
    }

    const conflict = validateSimulationLaunch({
      ...base,
      period: {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:12',
      },
      schedule: {
        ...base.schedule,
        records: [
          {
            id: 'r-1',
            groupId: 'group-1',
            destinationPointId: 'room-a',
            interval: { start: '09:00', end: '09:30' },
            rule: { kind: 'date', date: '2026-05-01' },
          },
          {
            id: 'r-2',
            groupId: 'group-1',
            destinationPointId: 'room-b',
            interval: { start: '09:05', end: '09:45' },
            rule: { kind: 'date', date: '2026-05-01' },
          },
        ],
      },
    })
    expect(conflict.ready).toBe(false)
    expect(
      conflict.diagnostics.some(
        (diagnostic) => diagnostic.code === 'INTERVAL_CONFLICT',
      ),
    ).toBe(true)
  })

  it('не изменяет переданные объекты при проверке', () => {
    const map = makeStartMap()
    const group = makeSmallGroup()
    const schedule = makeSmallSchedule()
    const before = JSON.stringify({ map, group, schedule })
    validateSimulationLaunch({
      map,
      groups: [group],
      schedule,
      settings: { seed: 5 },
    })
    expect(JSON.stringify({ map, group, schedule })).toBe(before)
  })
})
