import type { Vec2 } from '@/models/common'
import { isSupportedPoint } from '@/engine/geometry'

/**
 * Узкий структурный контракт навигации, необходимый расписаниям.
 * Не зависит от конкретного класса NavigationSystem и его внутренних полей,
 * поэтому изменения навигации затрагивают только реализацию этого метода.
 *
 * Третий аргумент — фактический радиус агента (как в актуальном API
 * NavigationSystem). Без него длина считается общим полем максимального
 * радиуса; `null` — цель/подход недоступны. Индивидуальный поиск поля не
 * выполняется: навигация лишь проверяет допустимость общего подхода.
 */
export interface ScheduleNavigationSource {
  getRouteLength(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM?: number,
  ): number | null
  readonly maxRadiusM?: number
  readonly cellSizeM?: number
}

/**
 * Кэш длин маршрутов между точками.
 *
 * Ключ включает объект навигации (через WeakMap), цель, координаты старта,
 * фактический радиус (если запрошен) и релевантные параметры поля
 * (максимальный радиус и размер ячейки). Скорость, запас времени и ожидание
 * в ключ не входят: они применяются на агента. Недоступные маршруты (`null`)
 * тоже кэшируются до смены объекта навигации.
 */
export class RouteLengthCache {
  private caches = new WeakMap<object, Map<string, number | null>>()

  getRouteLength(
    navigation: ScheduleNavigationSource,
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM?: number,
  ): number | null {
    if (!isSupportedPoint(startPosition)) return null
    const navigationKey = navigation as object
    let cache = this.caches.get(navigationKey)
    if (!cache) {
      cache = new Map()
      this.caches.set(navigationKey, cache)
    }
    const key = [
      goalPointId,
      startPosition.x,
      startPosition.y,
      agentRadiusM ?? '',
      navigation.maxRadiusM ?? '',
      navigation.cellSizeM ?? '',
    ].join('\u0000')
    if (cache.has(key)) return cache.get(key) ?? null
    const start = { x: startPosition.x, y: startPosition.y }
    const value =
      agentRadiusM === undefined
        ? navigation.getRouteLength(goalPointId, start)
        : navigation.getRouteLength(goalPointId, start, agentRadiusM)
    const normalized =
      typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? value
        : null
    cache.set(key, normalized)
    return normalized
  }

  clear(): void {
    // WeakMap нельзя очистить перечислением; новый кэш подменяет ссылку.
    this.caches = new WeakMap()
  }
}
