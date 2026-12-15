import type { MapEntity, MapPoint } from '@/models/map'

export const widths = [0.8, 0.9, 1, 1.1, 1.2]
export const axisX = 2
export const sections = { entrance: 7.5, center: 8.9, exit: 10.3 }
export const goal = {
  id: 'finish',
  name: 'Финиш',
  position: { x: axisX, y: 16.3 },
  room: { capacity: 60, throughput: 60 },
}

// Seyfried et al., рис. 2: три площадки 4 × 1,5 м. По тексту §2
// именно центр первой площадки отстоит от входа на 3 м.
function starts(): MapPoint[] {
  const points: MapPoint[] = []
  for (let row = 0; row < 9; row++) {
    const count = row % 3 === 1 ? 6 : 7
    // Центры равных ячеек; чередуем сдвиг на 2 см, чтобы не задавать
    // идеально зеркальные пары. Шаг рядов 0,5 м больше диаметра 0,44 м.
    for (let col = 0; col < count; col++) {
      const n = points.length + 1
      points.push({
        id: `start-${n}`,
        name: `Старт ${n}`,
        position: {
          x: (col + 0.5) * 4 / count + (row % 2 ? -0.02 : 0.02),
          y: 5 - row * 0.5,
        },
        room: { capacity: 1, throughput: 2 },
      })
    }
  }
  return points
}

export function bottleneckMap(width: number): MapEntity {
  if (!widths.includes(width)) throw new RangeError(`Недопустимая ширина: ${width}`)
  return {
    id: `bottleneck-${Math.round(width * 100)}`,
    name: `Сужение ${width} м`,
    bounds: { x: 0, y: 0, width: 4, height: 18 },
    obstacles: [-1, 1].map(side => {
      const outer = axisX + side * axisX
      const inner = axisX + side * width / 2
      return {
        id: side < 0 ? 'left' : 'right',
        name: side < 0 ? 'Слева' : 'Справа',
        closed: true,
        vertices: [
          { x: outer, y: sections.entrance },
          { x: inner, y: sections.entrance },
          { x: inner, y: sections.exit },
          { x: outer, y: sections.exit },
        ],
      }
    }),
    points: [...starts(), structuredClone(goal)],
  }
}
