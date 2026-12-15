import {
  expandScheduleOccurrences,
  groupOccurrencesByGroup,
  type ScheduleAdvanceResult,
  type ScheduleRoomController,
} from '@/engine/schedules'

export interface ResearchTrip {
  readonly agentIndex: number
  readonly occurrenceIndex: number
  readonly pointId: string
  readonly plannedMs: number
  readonly departedMs: number | null
  readonly departureKind: 'initial' | 'exit' | null
  readonly arrivedMs: number | null
  readonly travelTimeS: number | null
  readonly latenessS: number | null
  readonly status: 'pending' | 'notArrived' | 'arrived'
}

export interface ResearchRoom {
  readonly pointId: string
  readonly maxEntryQueue: number
  readonly maxExitQueue: number
}

export interface ResearchSummary {
  readonly totalCount: number
  readonly pendingCount: number
  readonly notArrivedCount: number
  readonly arrivedCount: number
  readonly travelCount: number
  readonly meanTravelTimeS: number | null
  readonly maxTravelTimeS: number | null
  readonly lateCount: number
  /** Доля среди вошедших (0..1); среднее опоздание также включает нули. */
  readonly lateShare: number | null
  readonly meanLatenessS: number | null
  readonly maxLatenessS: number | null
}

export interface ResearchReport {
  readonly modelTimeMs: number
  readonly trips: readonly ResearchTrip[]
  readonly rooms: readonly ResearchRoom[]
  readonly summary: ResearchSummary
}

function summarize(trips: readonly ResearchTrip[]): ResearchSummary {
  let pendingCount = 0
  let arrivedCount = 0
  let travelCount = 0
  let totalTravel = 0
  let maxTravel = 0
  let lateCount = 0
  let totalLateness = 0
  let maxLateness = 0
  for (const trip of trips) {
    if (trip.status === 'pending') pendingCount++
    if (trip.travelTimeS !== null) {
      travelCount++
      totalTravel += trip.travelTimeS
      maxTravel = Math.max(maxTravel, trip.travelTimeS)
    }
    if (trip.latenessS !== null) {
      arrivedCount++
      if (trip.latenessS > 0) lateCount++
      totalLateness += trip.latenessS
      maxLateness = Math.max(maxLateness, trip.latenessS)
    }
  }
  return {
    totalCount: trips.length,
    pendingCount,
    notArrivedCount: trips.length - pendingCount - arrivedCount,
    arrivedCount,
    travelCount,
    meanTravelTimeS: travelCount ? totalTravel / travelCount : null,
    maxTravelTimeS: travelCount ? maxTravel : null,
    lateCount,
    lateShare: arrivedCount ? lateCount / arrivedCount : null,
    meanLatenessS: arrivedCount ? totalLateness / arrivedCount : null,
    maxLatenessS: arrivedCount ? maxLateness : null,
  }
}

interface Visit {
  departedMs?: number
  departureKind?: 'initial' | 'exit'
  arrivedMs?: number
}

/** Храним только события. Полную таблицу агент × занятие строим по запросу. */
export class ResearchAccumulator {
  private readonly visits: Visit[][]
  private readonly waiting: number[] = []
  private readonly rooms: {
    pointId: string
    maxEntryQueue: number
    maxExitQueue: number
  }[]

  constructor(private readonly schedule: ScheduleRoomController) {
    this.visits = schedule.agents.map(() => [])
    for (const { index } of schedule.agents) {
      const target = schedule.getAgentState(index).targetOccurrenceIndex
      if (target === null) this.waiting.push(index)
      else this.start(index, target, schedule.periodStartMs)
    }
    const destinations = new Set(
      schedule.schedule.records.map((record) => record.destinationPointId),
    )
    this.rooms = schedule.map.points
      .filter((point) => destinations.has(point.id))
      .map((point) => ({ pointId: point.id, maxEntryQueue: 0, maxExitQueue: 0 }))
  }

  private start(agent: number, target: number, departedMs: number): void {
    this.visits[agent]![target] = { departedMs, departureKind: 'initial' }
  }

  observe(step: ScheduleAdvanceResult): void {
    const { rooms } = this.schedule
    for (const room of this.rooms) {
      // Остаток после обслуживания, как в снимке SimulationRun.
      room.maxEntryQueue = Math.max(
        room.maxEntryQueue,
        rooms.getQueuedEntryAgentIds(room.pointId).length,
      )
      room.maxExitQueue = Math.max(
        room.maxExitQueue,
        rooms.getQueuedExitAgentIds(room.pointId).length,
      )
    }
    // До первого назначения агент уже на карте. Он может получить цель
    // и войти на одном шаге, не появившись в goalPointIds.
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      const agent = this.waiting[i]!
      if (step.goalPointIds[agent] === null && step.activeMask[agent]) continue
      const state = this.schedule.getAgentState(agent)
      const target = state.targetOccurrenceIndex ?? state.insideOccurrenceIndex
      if (target === null) continue
      this.start(agent, target, step.timeMs)
      this.waiting[i] = this.waiting[this.waiting.length - 1]!
      this.waiting.pop()
    }
    for (const event of step.events) {
      const visits = this.visits[event.agentIndex]!
      const state = this.schedule.getAgentState(event.agentIndex)
      if (event.kind === 'entry' && state.insideOccurrenceIndex !== null) {
        // Переназначение на карте без выхода не создаёт фиктивный переход.
        const visit = (visits[state.insideOccurrenceIndex] ??= {})
        visit.arrivedMs = event.timeMs
      } else if (event.kind === 'exit' && state.targetOccurrenceIndex !== null) {
        visits[state.targetOccurrenceIndex] = {
          departedMs: event.timeMs,
          departureKind: 'exit',
        }
      }
    }
  }

  report(modelTimeMs: number): ResearchReport {
    const { schedule, period, agents, map } = this.schedule
    const plans = groupOccurrencesByGroup(expandScheduleOccurrences(schedule, period))
    const trips: ResearchTrip[] = []
    for (const { index: agentIndex, groupId } of agents) {
      const plan = plans.get(groupId) ?? []
      for (const [occurrenceIndex, occurrence] of plan.entries()) {
        const visit = this.visits[agentIndex]![occurrenceIndex]
        const plannedMs = occurrence.startMs
        const departedMs = visit?.departedMs ?? null
        const arrivedMs = visit?.arrivedMs ?? null
        trips.push({
          agentIndex,
          occurrenceIndex,
          pointId: occurrence.destinationPointId,
          plannedMs,
          departedMs,
          departureKind: visit?.departureKind ?? null,
          arrivedMs,
          travelTimeS:
            arrivedMs === null || departedMs === null
              ? null
              : (arrivedMs - departedMs) / 1000,
          latenessS:
            arrivedMs === null ? null : Math.max(0, arrivedMs - plannedMs) / 1000,
          status:
            arrivedMs !== null
              ? 'arrived'
              : plannedMs > modelTimeMs
                ? 'pending'
                : 'notArrived',
        })
      }
    }
    const peaks = new Map(this.rooms.map((room) => [room.pointId, room]))
    const rooms = map.points.map(({ id: pointId }) => ({
      pointId,
      maxEntryQueue: 0,
      maxExitQueue: 0,
      ...peaks.get(pointId),
    }))
    return { modelTimeMs, trips, rooms, summary: summarize(trips) }
  }
}
