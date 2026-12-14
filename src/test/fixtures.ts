import { AnalyticsSchema, type AnalyticsEntity } from '@/models/analytics'
import { AgentSchema, GroupSchema, type Agent, type GroupEntity } from '@/models/group'
import { MapSchema, type MapEntity, type MapPoint } from '@/models/map'
import {
  ScheduleSchema,
  type ExperimentPeriod,
  type ScheduleEntity,
  type ScheduleRecord,
} from '@/models/schedule'

export const MAP_ID = 'map-1'
export const START_POINT_ID = 'point-start'
export const ROOM_POINT_ID = 'point-room'
export const GROUP_ID = 'group-1'
export const SECOND_GROUP_ID = 'group-2'
export const SCHEDULE_ID = 'schedule-1'

export function makeAgent(id: string, fullName = 'Иванов Иван Иванович'): Agent {
  return AgentSchema.parse({
    id,
    fullName,
    radiusM: 0.25,
    maxSpeedMps: 1.4,
    accelerationMps2: 1.5,
  })
}

export function makeMap(options: { id?: string; omitPointIds?: string[] } = {}): MapEntity {
  const omit = new Set(options.omitPointIds ?? [])
  const points: MapPoint[] = [
    {
      id: START_POINT_ID,
      name: 'Вход',
      position: { x: 5, y: 5 },
      room: { capacity: 500, throughput: 2 },
    },
    {
      id: ROOM_POINT_ID,
      name: 'Зал',
      position: { x: 20, y: 20 },
      room: { capacity: 120, throughput: 1.5 },
    },
  ].filter((point) => !omit.has(point.id))

  return MapSchema.parse({
    id: options.id ?? MAP_ID,
    name: 'Этаж 1',
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    obstacles: [
      {
        id: 'wall-1',
        name: 'Перегородка',
        closed: false,
        vertices: [
          { x: 30, y: 30 },
          { x: 40, y: 30 },
        ],
      },
      {
        id: 'obstacle-1',
        name: 'Колонна',
        closed: true,
        vertices: [
          { x: 60, y: 60 },
          { x: 65, y: 60 },
          { x: 62.5, y: 65 },
        ],
      },
    ],
    points,
  })
}

export function makeGroup(
  options: { id?: string; name?: string; memberIds?: string[]; memberCount?: number } = {},
): GroupEntity {
  const ids =
    options.memberIds ??
    Array.from({ length: options.memberCount ?? 3 }, (_, index) => `agent-${index + 1}`)
  return GroupSchema.parse({
    id: options.id ?? GROUP_ID,
    name: options.name ?? 'Посетители',
    members: ids.map((id, index) => makeAgent(id, `Иванов Иван Иванович ${index + 1}`)),
  })
}

export function makeRecord(
  options: Partial<ScheduleRecord> & { id: string },
): ScheduleRecord {
  return {
    id: options.id,
    groupId: options.groupId ?? GROUP_ID,
    destinationPointId: options.destinationPointId ?? ROOM_POINT_ID,
    interval: options.interval ?? { start: '09:00', end: '10:00' },
    rule: options.rule ?? { kind: 'date', date: '2026-05-01' },
  }
}

export interface ScheduleOptions {
  id?: string
  name?: string
  mapId?: string
  groupId?: string
  startPointId?: string
  destinationPointId?: string
  count?: number
  experiment?: ExperimentPeriod
  records?: ScheduleRecord[]
  extraBindings?: ScheduleEntity['groupBindings']
}

export function makeSchedule(options: ScheduleOptions = {}): ScheduleEntity {
  const groupId = options.groupId ?? GROUP_ID
  const destinationPointId = options.destinationPointId ?? ROOM_POINT_ID
  return ScheduleSchema.parse({
    id: options.id ?? SCHEDULE_ID,
    name: options.name ?? 'Утренний заезд',
    mapId: options.mapId ?? MAP_ID,
    experiment: options.experiment ?? {
      start: '2026-05-01T08:00',
      end: '2026-05-02T12:00',
    },
    groupBindings: [
      {
        groupId,
        startPointId: options.startPointId ?? START_POINT_ID,
        count: options.count ?? 2,
      },
      ...(options.extraBindings ?? []),
    ],
    records: options.records ?? [
      makeRecord({
        id: 'record-1',
        groupId,
        destinationPointId,
      }),
    ],
  })
}

export function makeAnalytics(): AnalyticsEntity {
  return AnalyticsSchema.parse({
    id: 'analytics-1',
    name: 'Отчёт по зонам',
    mapId: MAP_ID,
    period: { start: '2026-05-01T08:00', end: '2026-05-02T12:00' },
    zones: [
      {
        id: 'zone-1',
        name: 'Входная зона',
        rect: { x: 0, y: 0, width: 10, height: 5 },
        observationWindow: { from: '2026-05-01T09:00', to: '2026-05-01T10:00' },
        metrics: {
          averageDensity: 0.1,
          peakDensity: 0.2,
          completedVisits: 2,
          completedVisitDurationsS: [3, 4.5],
          entrances: 3,
          exits: 2,
          averageSpeedMps: 1.2,
        },
      },
    ],
  })
}
