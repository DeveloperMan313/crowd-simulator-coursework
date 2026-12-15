import { generateAgents } from '../../../src/features/group-editor/group-generator'
import { GroupSchema, type GroupEntity } from '../../../src/models/group'
import { ScheduleSchema, type ScheduleEntity } from '../../../src/models/schedule'

const stream = [
  ['iu5-71b', 'ИУ5-71Б'],
  ['iu5-72b', 'ИУ5-72Б'],
  ['iu5-73b', 'ИУ5-73Б'],
  ['iu5-74b', 'ИУ5-74Б'],
  ['iu5-75b', 'ИУ5-75Б'],
  ['iu5-76b', 'ИУ5-76Б'],
  ['iu5i-71b', 'ИУ5И-71Б'],
  ['iu5c-91b', 'ИУ5Ц-91Б'],
  ['iu5c-92b', 'ИУ5Ц-92Б'],
  ['iu5c-93b', 'ИУ5Ц-93Б'],
] as const

function makeGroup(id: string, name: string, size: number, offset: number): GroupEntity {
  const members = generateAgents({
    count: size,
    seed: `guk-20261216:${id}`,
    createId: (i) => `${id}-${i + 1}`,
  }).map((member, i) => ({ ...member, fullName: `Студент Номер ${offset + i + 1}` }))
  return GroupSchema.parse({ id, name, members })
}

export function makeCohort({
  count, counter, staggerMinutes,
}: {
  count: number
  counter: number
  staggerMinutes: number
}): { groups: GroupEntity[]; schedule: ScheduleEntity } {
  if (![87, 174, 290].includes(count)) throw new RangeError('Допустимо 87, 174 или 290 студентов')
  if (![0, 50, 100, 150].includes(counter)) throw new RangeError('Допустимо 0, 50, 100 или 150 встречных')
  if (![0, 1, 3, 5].includes(staggerMinutes)) throw new RangeError('Допустим сдвиг на 0, 1, 3 или 5 минут')

  const groups = stream.map(([id, name], i) => makeGroup(id, name, 29, i * 29))
  if (counter > 0) groups.push(makeGroup('counter', 'Встречные (модель)', 150, stream.length * 29))

  const date = '2026-12-16'
  const rule = { kind: 'date', date }
  const groupBindings = groups.map(({ id }, i) => ({
    groupId: id,
    startPointId: id === 'counter' ? 'counter-start' : 'staging',
    count: id === 'counter'
      ? counter
      : Math.floor(count / stream.length) + Number(i < count % stream.length),
  }))
  const records = groups.flatMap(({ id }, i) => {
    const reverse = id === 'counter'
    // Гипотеза: последние пять учебных групп переносят вторую пару целиком.
    const shift = !reverse && i >= 5 ? staggerMinutes : 0
    return [
      {
        id: `${id}-1`, groupId: id, rule,
        destinationPointId: reverse ? 'counter-start' : 'room-524',
        interval: { start: '08:30', end: '10:00' },
      },
      {
        id: `${id}-2`, groupId: id, rule,
        destinationPointId: reverse ? 'counter-end' : 'room-515y',
        interval: { start: `10:${10 + shift}`, end: `11:${40 + shift}` },
      },
    ]
  })
  const schedule = ScheduleSchema.parse({
    id: 'guk', mapId: 'guk-floor5',
    name: `ГУК: 524 → 515ю (${count} + ${counter})` +
      (staggerMinutes ? ` — гипотеза: сдвиг на ${staggerMinutes} мин` : ''),
    experiment: { start: `${date}T09:55`, end: `${date}T10:25` },
    groupBindings, records,
  })
  return { groups, schedule }
}
