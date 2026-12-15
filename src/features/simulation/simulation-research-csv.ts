import type { ResearchReport } from '@/engine/research'
import type { MapPoint } from '@/models/map'
import { formatLocalDateTime } from '@/models/time'

const STATUS = {
  pending: 'По плану позже',
  notArrived: 'Не прибыл',
  arrived: 'Прибыл',
}

function modelDateTime(ms: number | null): string {
  if (ms === null) return ''
  const minute = Math.floor(ms / 60000) * 60000
  const [date, time] = formatLocalDateTime(minute).split('T')
  const seconds = Math.floor((ms - minute) / 1000)
  return `${date!.split('-').reverse().join('.')} ${time}:${String(seconds).padStart(2, '0')}`
}

function textCell(value: string): string {
  // Кавычки CSV не препятствуют выполнению формул в Excel.
  const prefix = /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(value) ? "'" : ''
  return `"${prefix}${value.replaceAll('"', '""')}"`
}

function secondsCell(value: number | null): string {
  return value === null ? '' : String(value).replace('.', ',')
}

export function simulationResearchCsv(
  report: Pick<ResearchReport, 'trips' | 'rooms'>,
  points: readonly Pick<MapPoint, 'id' | 'name'>[],
): string {
  const destinations = new Map(
    points.map((point, index) => [
      point.id,
      { number: index + 1, name: textCell(point.name) },
    ]),
  )
  const rooms = new Map(report.rooms.map((room) => [room.pointId, room]))
  const rows = [
    'Индекс агента;№ точки;Название точки;Прибытие по плану;Фактическое отправление;Фактическое прибытие;Длительность перехода, с;Опоздание, с;Макс. очередь на вход, чел.;Макс. очередь на выход, чел.;Статус',
  ]
  for (const trip of report.trips) {
    const point = destinations.get(trip.pointId)
    const room = rooms.get(trip.pointId)
    rows.push([
      trip.agentIndex,
      point?.number,
      point?.name ?? textCell(trip.pointId),
      modelDateTime(trip.plannedMs),
      modelDateTime(trip.departedMs),
      modelDateTime(trip.arrivedMs),
      secondsCell(trip.travelTimeS),
      secondsCell(trip.latenessS),
      room?.maxEntryQueue,
      room?.maxExitQueue,
      STATUS[trip.status],
    ].join(';'))
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`
}
