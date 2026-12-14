import { describe, expect, it } from 'vitest'
import {
  GENERATED_ACCELERATION_MPS2,
  GENERATED_MAX_SPEED_RANGE_MPS,
  GENERATED_RADIUS_RANGE_M,
  RUSSIAN_FIRST_NAMES,
  RUSSIAN_PATRONYMICS,
  RUSSIAN_SURNAMES,
  generateAgents,
} from './group-generator'

describe('генератор групп', () => {
  it('содержит три непустых набора русских строк ФИО', () => {
    expect(RUSSIAN_FIRST_NAMES.length).toBeGreaterThan(20)
    expect(RUSSIAN_SURNAMES.length).toBeGreaterThan(20)
    expect(RUSSIAN_PATRONYMICS.length).toBeGreaterThan(20)
    for (const list of [RUSSIAN_FIRST_NAMES, RUSSIAN_SURNAMES, RUSSIAN_PATRONYMICS]) {
      expect(list.every((item) => item.trim().length > 0)).toBe(true)
    }
  })

  it('детерминирован по seed и индексу', () => {
    const first = generateAgents({ count: 8, seed: 'поток-42' })
    const second = generateAgents({ count: 8, seed: 'поток-42' })
    expect(second).toEqual(first)

    const continued = generateAgents({ count: 8, seed: 'поток-42', startIndex: 0 })
    expect(continued.map((agent) => agent.fullName)).toEqual(first.map((agent) => agent.fullName))

    const otherSeed = generateAgents({ count: 8, seed: 'поток-43' })
    expect(otherSeed.map((agent) => agent.fullName)).not.toEqual(
      first.map((agent) => agent.fullName),
    )
  })

  it('соблюдает диапазоны генерации и составляет ФИО из трёх списков', () => {
    const agents = generateAgents({ count: 400, seed: 2026 })
    expect(agents).toHaveLength(400)
    for (const agent of agents) {
      expect(Number.isFinite(agent.radiusM)).toBe(true)
      expect(agent.radiusM).toBeGreaterThanOrEqual(GENERATED_RADIUS_RANGE_M[0])
      expect(agent.radiusM).toBeLessThanOrEqual(GENERATED_RADIUS_RANGE_M[1])
      expect(agent.maxSpeedMps).toBeGreaterThanOrEqual(GENERATED_MAX_SPEED_RANGE_MPS[0])
      expect(agent.maxSpeedMps).toBeLessThanOrEqual(GENERATED_MAX_SPEED_RANGE_MPS[1])
      expect(agent.accelerationMps2).toBe(GENERATED_ACCELERATION_MPS2)

      const parts = agent.fullName.split(' ')
      expect(parts).toHaveLength(3)
      expect(RUSSIAN_SURNAMES).toContain(parts[0])
      expect(RUSSIAN_FIRST_NAMES).toContain(parts[1])
      expect(RUSSIAN_PATRONYMICS).toContain(parts[2])
    }
    expect(new Set(agents.map((agent) => agent.id)).size).toBe(agents.length)
  })

  it('позволяет выдать собственные уникальные ID при генерации', () => {
    const ids: string[] = []
    const agents = generateAgents({
      count: 3,
      seed: 'ids',
      startIndex: 5,
      createId: (index) => `custom-${index}`,
    })
    ids.push(...agents.map((agent) => agent.id))
    expect(ids).toEqual(['custom-5', 'custom-6', 'custom-7'])
  })
})
