import { describe, expect, it } from 'vitest'
import type { ResearchTrip } from '@/engine/research'
import { parseLocalDateTime } from '@/models/time'
import { simulationResearchCsv } from './simulation-research-csv'

const midnight = parseLocalDateTime('2026-05-02T00:00')
const trip: ResearchTrip = {
  agentIndex: 0,
  occurrenceIndex: 0,
  pointId: 'room',
  plannedMs: midnight,
  departedMs: midnight - 2000,
  departureKind: 'exit',
  arrivedMs: midnight + 1250,
  travelTimeS: 3.25,
  latenessS: 1.25,
  status: 'arrived',
}

describe('Статистика переходов CSV', () => {
  it('сохраняет местную дату при смене суток, нули и пустые значения', () => {
    const csv = simulationResearchCsv({
      trips: [trip, {
        ...trip,
        agentIndex: 1,
        arrivedMs: null,
        travelTimeS: null,
        latenessS: null,
        status: 'notArrived',
      }],
      rooms: [{ pointId: 'room', maxEntryQueue: 4, maxExitQueue: 0 }],
    }, [{ id: 'start', name: 'Вход' }, { id: 'room', name: 'Зал' }])
    const rows = csv.split('\r\n')
    expect(rows[0]).toMatch(/^\uFEFFИндекс агента;/)
    expect(rows[1]).toBe(
      '0;2;"Зал";02.05.2026 00:00:00;01.05.2026 23:59:58;02.05.2026 00:00:01;3,25;1,25;4;0;Прибыл',
    )
    expect(rows[2]).toBe(
      '1;2;"Зал";02.05.2026 00:00:00;01.05.2026 23:59:58;;;;4;0;Не прибыл',
    )
  })

  it.each(['=', ' \t+', '-', '\r\n@'])('защищает название с префиксом %j', (prefix) => {
    const csv = simulationResearchCsv(
      { trips: [trip], rooms: [] },
      [{ id: 'room', name: `${prefix}Зал;"А"\n2` }],
    )
    expect(csv).toContain(`;"'${prefix}Зал;""А""\n2";`)
  })
})
