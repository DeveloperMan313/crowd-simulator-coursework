const base = {
  count: 174, counter: 50, staggerMinutes: 0, throughput: 2,
  followWeight: 1, separationWeight: 1, pathTimeMargin: 1.2, neighborAngleDeg: 30,
}

function campus(id: string, title: string, changes: Partial<typeof base>) {
  return { kind: 'campus' as const, id, title, ...base, ...changes }
}

export const campusCases = [
  campus('base', 'База', {}),
  ...[87, 290].map(count => campus(`n${count}`, `Поток ${count}`, { count })),
  ...[0, 100, 150].map(counter => campus(`c${counter}`, `Встречные ${counter}`, { counter })),
  ...[1, 3, 5].map(staggerMinutes =>
    campus(`s${staggerMinutes}`, `Сдвиг +${staggerMinutes} мин`, { staggerMinutes })),
  ...[1, 3].map(throughput =>
    campus(`d${throughput}`, `515ю: ${throughput} чел/с`, { throughput })),
  campus('angle0', 'Без согласования (10⁻¹⁴°)', { neighborAngleDeg: 1e-14 }),
  campus('sep05', 'Разделение ×0,5', { separationWeight: 0.5 }),
  campus('k2', 'Запас пути k = 2,0', { pathTimeMargin: 2 }),
  campus('k3', 'Запас пути k = 3,0', { pathTimeMargin: 3 }),
]
export const cases = [
  ...campusCases,
  ...[8, 9, 10, 11, 12].map(i => ({
    kind: 'bottleneck' as const, id: `w${i}`, title: `Проём ${(i / 10).toFixed(1)} м`, width: i / 10,
  })),
]
export type CampusCase = typeof campusCases[number]
export type Scenario = typeof cases[number]
export const hz = 30
