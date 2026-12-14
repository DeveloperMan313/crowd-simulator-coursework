import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import type {
  ExperimentPeriod,
  ScheduleEntity,
  ScheduleRecord,
} from '@/models/schedule'
import type { ModelSettings } from '@/models/settings'
import type { SimulationLaunchInput } from './types'

export interface SmallSceneOptions {
  readonly period?: ExperimentPeriod
  readonly settings?: Partial<ModelSettings>
  readonly renderEnabled?: boolean
  readonly obstacles?: MapEntity['obstacles']
  readonly points?: MapEntity['points']
  readonly members?: GroupEntity['members']
  readonly records?: ScheduleRecord[]
  readonly bindings?: ScheduleEntity['groupBindings']
  readonly startPointId?: string
  readonly zones?: SimulationLaunchInput['zones']
}

export function makeStartMap(
  options: {
    readonly width?: number
    readonly height?: number
    readonly points?: MapEntity['points']
    readonly obstacles?: MapEntity['obstacles']
  } = {},
): MapEntity {
  return {
    id: 'map-1',
    name: 'Малая сцена',
    bounds: {
      x: 0,
      y: 0,
      width: options.width ?? 12,
      height: options.height ?? 8,
    },
    obstacles: options.obstacles ?? [],
    points: options.points ?? [
      {
        id: 'start',
        name: 'Вход',
        position: { x: 1, y: 2 },
        room: { capacity: 500, throughput: 2 },
      },
      {
        id: 'room-a',
        name: 'Зал A',
        position: { x: 4, y: 2 },
        room: { capacity: 1, throughput: 2 },
      },
      {
        id: 'room-b',
        name: 'Зал B',
        position: { x: 7, y: 2 },
        room: { capacity: 1, throughput: 2 },
      },
    ],
  }
}

export function makeSmallGroup(
  options: {
    readonly id?: string
    readonly members?: GroupEntity['members']
  } = {},
): GroupEntity {
  return {
    id: options.id ?? 'group-1',
    name: 'Посетители',
    members: options.members ?? [
      {
        id: 'agent-1',
        fullName: 'Иванов Иван Иванович',
        radiusM: 0.25,
        maxSpeedMps: 10,
        accelerationMps2: 20,
      },
    ],
  }
}

export function makeSmallSchedule(options: SmallSceneOptions = {}): ScheduleEntity {
  const groupId = 'group-1'
  return {
    id: 'schedule-1',
    name: 'Короткое расписание',
    mapId: 'map-1',
    experiment: options.period ?? {
      start: '2026-05-01T09:00',
      end: '2026-05-01T09:02',
    },
    groupBindings: options.bindings ?? [
      { groupId, startPointId: options.startPointId ?? 'start', count: 1 },
    ],
    records: options.records ?? [
      {
        id: 'r-a',
        groupId,
        destinationPointId: 'room-a',
        interval: { start: '09:00', end: '09:01' },
        rule: { kind: 'date', date: '2026-05-01' },
      },
      {
        id: 'r-b',
        groupId,
        destinationPointId: 'room-b',
        interval: { start: '09:01', end: '09:02' },
        rule: { kind: 'date', date: '2026-05-01' },
      },
    ],
    settings: { pathTimeMargin: 1.2 },
  }
}

export function makeSmallLaunchInput(
  options: SmallSceneOptions = {},
): SimulationLaunchInput {
  return {
    map: makeStartMap({
      obstacles: options.obstacles,
      points: options.points,
    }),
    groups: [makeSmallGroup({ members: options.members })],
    schedule: makeSmallSchedule(options),
    ...(options.settings !== undefined ? { settings: options.settings } : {}),
    ...(options.renderEnabled !== undefined
      ? { renderEnabled: options.renderEnabled }
      : {}),
    ...(options.zones !== undefined ? { zones: options.zones } : {}),
  }
}

export function makeUnreachableLaunchInput(
  period?: ExperimentPeriod,
): SimulationLaunchInput {
  const walls: MapEntity['obstacles'] = [
    {
      id: 'wall-west',
      name: '',
      closed: false,
      vertices: [
        { x: 8, y: 3 },
        { x: 8, y: 5 },
      ],
    },
    {
      id: 'wall-north',
      name: '',
      closed: false,
      vertices: [
        { x: 8, y: 5 },
        { x: 10, y: 5 },
      ],
    },
    {
      id: 'wall-east',
      name: '',
      closed: false,
      vertices: [
        { x: 10, y: 3 },
        { x: 10, y: 5 },
      ],
    },
    {
      id: 'wall-south',
      name: '',
      closed: false,
      vertices: [
        { x: 10, y: 3 },
        { x: 8, y: 3 },
      ],
    },
  ]
  return {
    map: makeStartMap({
      obstacles: walls,
      points: [
        {
          id: 'start',
          name: 'Вход',
          position: { x: 1, y: 2 },
          room: { capacity: 500, throughput: 2 },
        },
        {
          id: 'blocked-room',
          name: 'Закрытая комната',
          position: { x: 9, y: 4 },
          room: { capacity: 10, throughput: 2 },
        },
      ],
    }),
    groups: [makeSmallGroup()],
    schedule: makeSmallSchedule({
      period: period ?? {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:01',
      },
      bindings: [{ groupId: 'group-1', startPointId: 'start', count: 1 }],
      records: [
        {
          id: 'r-blocked',
          groupId: 'group-1',
          destinationPointId: 'blocked-room',
          interval: { start: '09:00', end: '09:01' },
          rule: { kind: 'date', date: '2026-05-01' },
        },
      ],
    }),
  }
}

export function makeSmallApproachLaunchInput(): SimulationLaunchInput {
  const narrowRecord = (id: string, groupId: string): ScheduleRecord => ({
    id,
    groupId,
    destinationPointId: 'narrow-room',
    interval: { start: '09:00', end: '09:01' },
    rule: { kind: 'date', date: '2026-05-01' },
  })
  return {
    map: makeStartMap({
      width: 10,
      height: 10,
      obstacles: [
        {
          id: 'wall',
          name: '',
          closed: false,
          vertices: [
            { x: 5, y: 0.1 },
            { x: 5, y: 9.9 },
          ],
        },
      ],
      points: [
        {
          id: 'start-small',
          name: 'Вход малого',
          position: { x: 1, y: 4 },
          room: { capacity: 500, throughput: 2 },
        },
        {
          id: 'start-large',
          name: 'Вход большого',
          position: { x: 3.2, y: 4 },
          room: { capacity: 500, throughput: 2 },
        },
        {
          id: 'narrow-room',
          name: 'Узкая цель',
          position: { x: 4.5, y: 4 },
          room: { capacity: 10, throughput: 2 },
        },
      ],
    }),
    groups: [
      makeSmallGroup({
        id: 'group-small',
        members: [
          {
            id: 'small',
            fullName: 'Малый агент',
            radiusM: 0.2,
            maxSpeedMps: 2,
            accelerationMps2: 2,
          },
        ],
      }),
      makeSmallGroup({
        id: 'group-large',
        members: [
          {
            id: 'large',
            fullName: 'Большой агент',
            radiusM: 0.8,
            maxSpeedMps: 2,
            accelerationMps2: 2,
          },
        ],
      }),
    ],
    schedule: makeSmallSchedule({
      period: {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:02',
      },
      bindings: [
        { groupId: 'group-small', startPointId: 'start-small', count: 1 },
        { groupId: 'group-large', startPointId: 'start-large', count: 1 },
      ],
      records: [
        narrowRecord('r-small', 'group-small'),
        narrowRecord('r-large', 'group-large'),
      ],
    }),
    settings: { stepFrequencyHz: 10 },
  }
}

export function makeOversizedRadiusLaunchInput(): SimulationLaunchInput {
  const input = makeSmallLaunchInput({
    period: {
      start: '2026-05-01T09:00',
      end: '2026-05-01T09:01',
    },
  })
  return {
    ...input,
    groups: [
      {
        id: 'group-1',
        name: 'Посетители',
        members: [
          {
            id: 'huge',
            fullName: 'Слишком большой агент',
            radiusM: 1.2,
            maxSpeedMps: 1,
            accelerationMps2: 1,
          },
        ],
      },
    ],
    map: {
      ...input.map,
      bounds: { x: 0, y: 0, width: 2, height: 2 },
      obstacles: [],
      points: [
        {
          id: 'start',
          name: 'Вход',
          position: { x: 1, y: 1 },
          room: { capacity: 500, throughput: 2 },
        },
        {
          id: 'room-a',
          name: 'Зал A',
          position: { x: 1.5, y: 1.5 },
          room: { capacity: 1, throughput: 2 },
        },
      ],
    },
    schedule: {
      ...input.schedule,
      experiment: {
        start: '2026-05-01T09:00',
        end: '2026-05-01T09:01',
      },
      records: [
        {
          id: 'r-a',
          groupId: 'group-1',
          destinationPointId: 'room-a',
          interval: { start: '09:00', end: '09:01' },
          rule: { kind: 'date', date: '2026-05-01' },
        },
      ],
    },
  }
}
