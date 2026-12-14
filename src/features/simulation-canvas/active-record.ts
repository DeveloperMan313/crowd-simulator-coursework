import type { SelectedAgentDetails } from '@/engine/core'
import {
  expandScheduleOccurrences,
  groupOccurrencesByGroup,
} from '@/engine/schedules'
import type { ScheduleEntity, ScheduleRecord } from '@/models/schedule'
import { formatLocalDateTime } from '@/models/time'
import { findScheduleRecord } from './schedule-format'
import type { SimulationFrame } from './snapshot'

export type GroupOccurrence = ReturnType<typeof expandScheduleOccurrences>[number]

export interface RecordHistoryEntry {
  readonly scheduleId: string | null
  readonly runId: string | null
  readonly periodStartMs: number
  readonly periodEndMs: number
  readonly agentId: string
  readonly groupId: string
  readonly recordId: string
  readonly occurrenceIndex: number | null
  readonly destinationPointId: string | null
  readonly modelTimeMs: number
}

export interface ResolvedActiveRecord {
  readonly recordId: string | null
  readonly record: ScheduleRecord | null
  readonly occurrenceIndex: number | null
  readonly destinationPointId: string | null
}

const EMPTY_RECORD: ResolvedActiveRecord = {
  recordId: null,
  record: null,
  occurrenceIndex: null,
  destinationPointId: null,
}

/**
 * Повторяет развёртку календаря движка для периода из снимка, чтобы
 * учитывать даты, правила и ночные интервалы без локального времени браузера.
 */
export function getGroupOccurrencesForPeriod(
  schedule: ScheduleEntity,
  periodStartMs: number | undefined,
  periodEndMs: number | undefined,
  groupId: string,
): readonly GroupOccurrence[] {
  if (
    periodStartMs === undefined ||
    periodEndMs === undefined ||
    !Number.isFinite(periodStartMs) ||
    !Number.isFinite(periodEndMs) ||
    periodStartMs >= periodEndMs
  ) {
    return []
  }
  try {
    const period = {
      start: formatLocalDateTime(periodStartMs),
      end: formatLocalDateTime(periodEndMs),
    }
    const expanded = expandScheduleOccurrences(schedule, period)
    return groupOccurrencesByGroup(expanded).get(groupId) ?? []
  } catch {
    return []
  }
}

export function getGroupOccurrences(
  schedule: ScheduleEntity,
  frame: SimulationFrame | null,
  groupId: string,
): readonly GroupOccurrence[] {
  if (!frame) return []
  return getGroupOccurrencesForPeriod(
    schedule,
    frame.periodStartMs,
    frame.periodEndMs,
    groupId,
  )
}

export function observeSelectedTarget(
  history: Map<string, RecordHistoryEntry>,
  schedule: ScheduleEntity | null,
  frame: SimulationFrame | null,
  agent: SelectedAgentDetails,
): void {
  if (!frame || agent.phase !== 'on-map') return
  if (!agent.targetRecordId) {
    history.delete(agent.agentId)
    return
  }
  const record = findScheduleRecord(schedule, agent.targetRecordId)
  const destinationPointId =
    record?.destinationPointId ?? agent.goalPointId ?? null
  history.set(agent.agentId, {
    scheduleId: schedule?.id ?? null,
    runId: frame.runId,
    periodStartMs: frame.periodStartMs,
    periodEndMs: frame.periodEndMs,
    agentId: agent.agentId,
    groupId: agent.groupId,
    recordId: agent.targetRecordId,
    occurrenceIndex: agent.targetOccurrenceIndex,
    destinationPointId,
    modelTimeMs: frame.modelTimeMs,
  })
}

function historyStillMatches(
  entry: RecordHistoryEntry,
  schedule: ScheduleEntity | null,
  frame: SimulationFrame,
  agent: SelectedAgentDetails,
  occurrences: readonly GroupOccurrence[],
): boolean {
  if (entry.agentId !== agent.agentId || entry.groupId !== agent.groupId) {
    return false
  }
  if (schedule && entry.scheduleId && entry.scheduleId !== schedule.id) {
    return false
  }
  if (
    entry.periodStartMs !== frame.periodStartMs ||
    entry.periodEndMs !== frame.periodEndMs
  ) {
    return false
  }
  if (entry.runId && frame.runId && entry.runId !== frame.runId) {
    return false
  }
  if (
    Number.isFinite(frame.modelTimeMs) &&
    frame.modelTimeMs < entry.modelTimeMs
  ) {
    return false
  }
  if (
    agent.insidePointId &&
    entry.destinationPointId &&
    entry.destinationPointId !== agent.insidePointId
  ) {
    return false
  }
  if (schedule) {
    const record = findScheduleRecord(schedule, entry.recordId)
    if (!record) return false
    if (
      agent.insidePointId &&
      record.destinationPointId !== agent.insidePointId
    ) {
      return false
    }
  }
  if (occurrences.length > 0) {
    if (entry.occurrenceIndex !== null) {
      const occurrence = occurrences[entry.occurrenceIndex]
      if (!occurrence) return false
      if (occurrence.recordId !== entry.recordId) return false
      if (
        agent.insidePointId &&
        occurrence.destinationPointId !== agent.insidePointId
      ) {
        return false
      }
    } else if (
      !occurrences.some(
        (occurrence) =>
          occurrence.recordId === entry.recordId &&
          (!agent.insidePointId ||
            occurrence.destinationPointId === agent.insidePointId),
      )
    ) {
      return false
    }
  }
  return true
}

interface SelectedAgentDetailsWithInsideRecord extends SelectedAgentDetails {
  /** Нужное поле контракта ядра: запись, в помещении которой находится агент. */
  readonly insideRecordId?: unknown
  /** Нужное поле контракта ядра: индекс occurrence внутри плана группы. */
  readonly insideOccurrenceIndex?: unknown
}

function coreInsideRecord(
  agent: SelectedAgentDetails,
  schedule: ScheduleEntity | null,
  occurrences: readonly GroupOccurrence[],
): ResolvedActiveRecord | null {
  const extended = agent as SelectedAgentDetailsWithInsideRecord
  const rawIndex = extended.insideOccurrenceIndex
  const occurrenceIndex =
    typeof rawIndex === 'number' &&
    Number.isSafeInteger(rawIndex) &&
    rawIndex >= 0
      ? rawIndex
      : null
  const rawRecordId =
    typeof extended.insideRecordId === 'string' &&
    extended.insideRecordId.trim().length > 0
      ? extended.insideRecordId
      : null

  const occurrence =
    occurrenceIndex !== null ? occurrences[occurrenceIndex] : undefined
  if (
    occurrence &&
    agent.insidePointId &&
    occurrence.destinationPointId !== agent.insidePointId
  ) {
    return null
  }
  const recordId = rawRecordId ?? occurrence?.recordId ?? null
  if (!recordId) return null

  const record = findScheduleRecord(schedule, recordId)
  if (schedule && !record && !occurrence) {
    return null
  }
  if (
    record &&
    agent.insidePointId &&
    record.destinationPointId !== agent.insidePointId
  ) {
    return null
  }
  return {
    recordId,
    record,
    occurrenceIndex:
      occurrence && occurrence.recordId === recordId
        ? occurrenceIndex
        : null,
    destinationPointId:
      record?.destinationPointId ??
      occurrence?.destinationPointId ??
      agent.insidePointId,
  }
}

/**
 * Определяет действующую запись для панели. Для агента в помещении
 * приоритет имеют явные поля снимка (insideRecordId/insideOccurrenceIndex),
 * затем наблюдённая до входа цель и только однозначные данные расписания.
 * При неоднозначности возвращается пустой результат, чтобы не показать
 * чужую запись при раннем прибытии, очереди или ночном интервале.
 */
export function resolveActiveRecord(input: {
  readonly schedule: ScheduleEntity | null
  readonly frame: SimulationFrame | null
  readonly agent: SelectedAgentDetails | null
  readonly occurrences: readonly GroupOccurrence[]
  readonly history: ReadonlyMap<string, RecordHistoryEntry>
}): ResolvedActiveRecord {
  const { schedule, frame, agent, occurrences, history } = input
  if (!agent) return EMPTY_RECORD

  if (agent.phase !== 'inside') {
    const recordId = agent.targetRecordId
    if (!recordId) return EMPTY_RECORD
    const record = findScheduleRecord(schedule, recordId)
    return {
      recordId,
      record,
      occurrenceIndex: agent.targetOccurrenceIndex,
      destinationPointId:
        record?.destinationPointId ?? agent.goalPointId ?? null,
    }
  }

  const fromCore = coreInsideRecord(agent, schedule, occurrences)
  if (fromCore) return fromCore

  const entry = history.get(agent.agentId)
  if (entry && frame && historyStillMatches(entry, schedule, frame, agent, occurrences)) {
    const record = findScheduleRecord(schedule, entry.recordId)
    return {
      recordId: entry.recordId,
      record,
      occurrenceIndex: entry.occurrenceIndex,
      destinationPointId:
        record?.destinationPointId ??
        entry.destinationPointId ??
        agent.insidePointId,
    }
  }

  if (!schedule) return EMPTY_RECORD

  const candidates = occurrences.filter((occurrence) => {
    if (
      agent.insidePointId &&
      occurrence.destinationPointId !== agent.insidePointId
    ) {
      return false
    }
    return findScheduleRecord(schedule, occurrence.recordId) !== null
  })
  if (candidates.length === 0) return EMPTY_RECORD

  const recordIds = new Set(candidates.map((occurrence) => occurrence.recordId))
  if (recordIds.size !== 1) return EMPTY_RECORD

  const recordId = candidates[0]!.recordId
  const recordIndex =
    candidates.length === 1 ? occurrences.indexOf(candidates[0]!) : -1
  return {
    recordId,
    record: findScheduleRecord(schedule, recordId),
    occurrenceIndex: recordIndex >= 0 ? recordIndex : null,
    destinationPointId: candidates[0]!.destinationPointId,
  }
}
