import type { MapEntity } from '@/models/map'

function numberToken(value: number): string {
  return Object.is(value, -0) ? '0' : String(value)
}

function hashString(value: string): string {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193) >>> 0
    second = Math.imul(second ^ code, 0x85ebca6b) >>> 0
  }
  return `${(first >>> 0).toString(16).padStart(8, '0')}${(
    second >>> 0
  )
    .toString(16)
    .padStart(8, '0')}`
}

/**
 * Детерминированный отпечаток геометрии карты для проверки совместимости
 * сохранённых полей: границы, препятствия и позиции точек. Порядок объектов
 * сохраняется, поэтому любое перемещение точки или изменение геометрии
 * меняет отпечаток.
 */
export function computeFlowFieldMapFingerprint(map: MapEntity): string {
  const parts: string[] = [
    'flow-field-view-v1',
    map.id,
    numberToken(map.bounds.x),
    numberToken(map.bounds.y),
    numberToken(map.bounds.width),
    numberToken(map.bounds.height),
  ]
  for (const obstacle of map.obstacles) {
    parts.push('o', obstacle.id, obstacle.closed ? '1' : '0')
    for (const vertex of obstacle.vertices) {
      parts.push(numberToken(vertex.x), numberToken(vertex.y))
    }
  }
  for (const point of map.points) {
    parts.push(
      'p',
      point.id,
      numberToken(point.position.x),
      numberToken(point.position.y),
    )
  }
  return hashString(parts.join('|'))
}
