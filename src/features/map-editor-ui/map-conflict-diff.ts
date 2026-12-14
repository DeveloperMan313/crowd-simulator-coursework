import type { MapEntity, MapObstacle, MapPoint } from '@/models/map'

export type ConflictRowStatus = 'same' | 'changed' | 'only-incoming' | 'only-existing'

export interface ConflictRow {
  key: string
  group: 'map' | 'obstacles' | 'points'
  label: string
  incoming: string
  existing: string
  status: ConflictRowStatus
}

export interface MapVersionSummary {
  id: string
  name: string
  bounds: string
  obstaclesCount: number
  pointsCount: number
}

export interface MapConflictDiff {
  incomingSummary: MapVersionSummary
  existingSummary: MapVersionSummary | null
  rows: ConflictRow[]
  differences: ConflictRow[]
  hasDifferences: boolean
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value)
  if (Object.is(value, -0)) return '0'
  // Точное представление важно для подтверждения показанного снимка:
  // значения вроде 100 и 100.0004 должны различаться в диалоге.
  return String(value)
}

function formatBounds(map: MapEntity): string {
  const { x, y, width, height } = map.bounds
  return `${formatNumber(x)}; ${formatNumber(y)} · ${formatNumber(width)} × ${formatNumber(height)} м`
}

export function summarizeMapVersion(map: MapEntity): MapVersionSummary {
  return {
    id: map.id,
    name: map.name,
    bounds: formatBounds(map),
    obstaclesCount: map.obstacles.length,
    pointsCount: map.points.length,
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const result: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      result[key] = canonicalize(record[key])
    }
    return result
  }
  return value
}

function valuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b))
}

function formatObstacle(obstacle: MapObstacle): string {
  const name = obstacle.name.trim() || 'без имени'
  const kind = obstacle.closed ? 'замкнутое' : 'открытая стена'
  const vertices = obstacle.vertices
    .map((vertex) => `(${formatNumber(vertex.x)}; ${formatNumber(vertex.y)})`)
    .join(', ')
  return `${name} · ${kind} · ${obstacle.vertices.length} верш. [${vertices}]`
}

function formatPoint(point: MapPoint): string {
  return `${point.name} · (${formatNumber(point.position.x)}; ${formatNumber(point.position.y)}) м · ${point.room.capacity} чел · ${formatNumber(point.room.throughput)} чел/с`
}

function statusFor(incoming: string, existing: string, changed: boolean): ConflictRowStatus {
  if (incoming === '—') return 'only-existing'
  if (existing === '—') return 'only-incoming'
  return changed ? 'changed' : 'same'
}

/**
 * Содержательное сравнение входящей карты и актуального снимка из хранилища.
 * Возвращает отдельные строки по свойствам карты и по каждому объекту/точке,
 * чтобы диалог конфликта показывал именно различия, а не только имя и ID.
 */
export function buildMapConflictDiff(
  incoming: MapEntity,
  existing: MapEntity | null,
): MapConflictDiff {
  const incomingSummary = summarizeMapVersion(incoming)
  if (!existing) {
    const rows: ConflictRow[] = [
      {
        key: 'map:name',
        group: 'map',
        label: 'Имя',
        incoming: incoming.name,
        existing: '—',
        status: 'only-incoming',
      },
      {
        key: 'map:bounds',
        group: 'map',
        label: 'Границы',
        incoming: formatBounds(incoming),
        existing: '—',
        status: 'only-incoming',
      },
      {
        key: 'map:obstacles',
        group: 'map',
        label: 'Препятствия',
        incoming: `${incoming.obstacles.length} шт.`,
        existing: '—',
        status: 'only-incoming',
      },
      {
        key: 'map:points',
        group: 'map',
        label: 'Точки',
        incoming: `${incoming.points.length} шт.`,
        existing: '—',
        status: 'only-incoming',
      },
    ]
    return {
      incomingSummary,
      existingSummary: null,
      rows,
      differences: rows,
      hasDifferences: true,
    }
  }

  const existingSummary = summarizeMapVersion(existing)
  const rows: ConflictRow[] = []

  const addMapRow = (
    key: string,
    label: string,
    incomingValue: string,
    existingValue: string,
    changed: boolean,
  ): void => {
    rows.push({
      key,
      group: 'map',
      label,
      incoming: incomingValue,
      existing: existingValue,
      status: changed ? 'changed' : 'same',
    })
  }

  addMapRow(
    'map:name',
    'Имя',
    incoming.name,
    existing.name,
    incoming.name !== existing.name,
  )
  addMapRow(
    'map:bounds',
    'Границы',
    formatBounds(incoming),
    formatBounds(existing),
    !valuesEqual(incoming.bounds, existing.bounds),
  )
  addMapRow(
    'map:obstacles',
    'Препятствия',
    `${incoming.obstacles.length} шт.`,
    `${existing.obstacles.length} шт.`,
    incoming.obstacles.length !== existing.obstacles.length,
  )
  addMapRow(
    'map:points',
    'Точки',
    `${incoming.points.length} шт.`,
    `${existing.points.length} шт.`,
    incoming.points.length !== existing.points.length,
  )

  const incomingObstacles = new Map(incoming.obstacles.map((item) => [item.id, item]))
  const existingObstacles = new Map(existing.obstacles.map((item) => [item.id, item]))
  const obstacleIds = [...new Set([...incomingObstacles.keys(), ...existingObstacles.keys()])].sort()
  for (const id of obstacleIds) {
    const incomingObstacle = incomingObstacles.get(id)
    const existingObstacle = existingObstacles.get(id)
    const incomingText = incomingObstacle ? formatObstacle(incomingObstacle) : '—'
    const existingText = existingObstacle ? formatObstacle(existingObstacle) : '—'
    const changed = !incomingObstacle || !existingObstacle || !valuesEqual(incomingObstacle, existingObstacle)
    rows.push({
      key: `obstacle:${id}`,
      group: 'obstacles',
      label: `Препятствие ${id}`,
      incoming: incomingText,
      existing: existingText,
      status: statusFor(incomingText, existingText, changed),
    })
  }

  const incomingPoints = new Map(incoming.points.map((item) => [item.id, item]))
  const existingPoints = new Map(existing.points.map((item) => [item.id, item]))
  const pointIds = [...new Set([...incomingPoints.keys(), ...existingPoints.keys()])].sort()
  for (const id of pointIds) {
    const incomingPoint = incomingPoints.get(id)
    const existingPoint = existingPoints.get(id)
    const incomingText = incomingPoint ? formatPoint(incomingPoint) : '—'
    const existingText = existingPoint ? formatPoint(existingPoint) : '—'
    const changed = !incomingPoint || !existingPoint || !valuesEqual(incomingPoint, existingPoint)
    rows.push({
      key: `point:${id}`,
      group: 'points',
      label: `Точка ${id}`,
      incoming: incomingText,
      existing: existingText,
      status: statusFor(incomingText, existingText, changed),
    })
  }

  const differences = rows.filter((row) => row.status !== 'same')
  return {
    incomingSummary,
    existingSummary,
    rows,
    differences,
    hasDifferences: differences.length > 0,
  }
}
