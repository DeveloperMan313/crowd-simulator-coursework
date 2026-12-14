import { describe, expect, it } from 'vitest'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import { worldToScreen } from '@/renderer/camera'
import {
  nextZoneId,
  normalizeZoneRect,
  pickZoneAtPoint,
  pickZoneResizeHandle,
  resizeZoneRect,
  zoneHandlePosition,
  zoneRectContainsPoint,
  zoneRectsEqual,
} from './geometry'
import {
  createZoneConfigFromRect,
  validateZoneDraft,
  zoneToDraftFields,
} from './validation'

function zone(
  id: string,
  rect: ZoneAnalyticsConfig['rect'],
): ZoneAnalyticsConfig {
  return {
    id,
    name: `Зона ${id}`,
    rect,
    observationWindow: {
      from: '2026-05-01T09:00',
      to: '2026-05-01T10:00',
    },
  }
}

describe('геометрия прямоугольных зон', () => {
  it('нормализует прямоугольник при перетаскивании в обе стороны', () => {
    expect(normalizeZoneRect({ x: 10, y: 8 }, { x: 4, y: 2 })).toEqual({
      x: 4,
      y: 2,
      width: 6,
      height: 6,
    })
    expect(normalizeZoneRect({ x: 4, y: 2 }, { x: 10, y: 8 })).toEqual({
      x: 4,
      y: 2,
      width: 6,
      height: 6,
    })
    expect(
      normalizeZoneRect({ x: 10, y: 2 }, { x: 4, y: 8 }),
    ).toEqual({ x: 4, y: 2, width: 6, height: 6 })
  })

  it('использует полуоткрытые границы и выбирает верхнюю зону', () => {
    const rect = { x: 0, y: 0, width: 10, height: 5 }
    expect(zoneRectContainsPoint(rect, { x: 0, y: 0 })).toBe(true)
    expect(zoneRectContainsPoint(rect, { x: 9.999, y: 4.999 })).toBe(true)
    expect(zoneRectContainsPoint(rect, { x: 10, y: 2 })).toBe(false)
    expect(zoneRectContainsPoint(rect, { x: 2, y: 5 })).toBe(false)

    const lower = zone('lower', rect)
    const upper = zone('upper', rect)
    expect(pickZoneAtPoint([lower, upper], { x: 1, y: 1 })?.id).toBe('upper')
    expect(pickZoneAtPoint([lower, upper], { x: 20, y: 20 })).toBeNull()
  })

  it('меняет выбранную грань и угол, сохраняя положительный размер', () => {
    const rect = { x: 2, y: 3, width: 4, height: 5 }
    expect(resizeZoneRect(rect, 'se', { x: 8, y: 10 })).toEqual({
      x: 2,
      y: 3,
      width: 6,
      height: 7,
    })
    expect(resizeZoneRect(rect, 'nw', { x: 0, y: 1 })).toEqual({
      x: 0,
      y: 1,
      width: 6,
      height: 7,
    })
    expect(resizeZoneRect(rect, 'e', { x: 3, y: 99 })).toEqual({
      x: 2,
      y: 3,
      width: 1,
      height: 5,
    })
    expect(resizeZoneRect(rect, 'w', { x: 99, y: 99 }).width).toBeGreaterThan(0)
    expect(
      zoneRectsEqual(
        resizeZoneRect(rect, 'n', { x: 99, y: 4 }),
        { x: 2, y: 4, width: 4, height: 4 },
      ),
    ).toBe(true)
  })

  it('находит маркер в экранных пикселях через публичную камеру', () => {
    const rect = { x: 0, y: 0, width: 10, height: 5 }
    const camera = { center: { x: 5, y: 2.5 }, zoom: 12 }
    const viewport = { cssWidth: 800, cssHeight: 600, dpr: 2 }
    for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const) {
      const screen = worldToScreen(
        zoneHandlePosition(rect, handle),
        camera,
        viewport,
      )
      expect(
        pickZoneResizeHandle(rect, screen, camera, viewport),
      ).toBe(handle)
    }
    const far = { x: 0, y: 0 }
    expect(pickZoneResizeHandle(rect, far, camera, viewport)).toBeNull()
  })

  it('подбирает следующий уникальный ID зоны', () => {
    expect(nextZoneId([])).toBe('zone-1')
    expect(
      nextZoneId([zone('zone-1', { x: 0, y: 0, width: 1, height: 1 })]),
    ).toBe('zone-2')
    expect(
      nextZoneId([
        zone('zone-2', { x: 0, y: 0, width: 1, height: 1 }),
        zone('custom', { x: 0, y: 0, width: 1, height: 1 }),
      ]),
    ).toBe('zone-1')
  })
})

describe('валидация черновика зоны', () => {
  const validZone = zone('zone-1', {
    x: 1,
    y: 2,
    width: 10,
    height: 5,
  })

  it('собирает конфигурацию из полей и обрезает имя', () => {
    const fields = {
      ...zoneToDraftFields(validZone),
      name: '  Входная зона  ',
    }
    const result = validateZoneDraft('zone-1', fields)
    expect(result).toEqual({
      ok: true,
      config: {
        ...validZone,
        name: 'Входная зона',
      },
    })
  })

  it('сообщает ошибки по полям для границ, имени и окна', () => {
    const result = validateZoneDraft('zone-1', {
      name: '   ',
      x: '1',
      y: '2',
      width: '0',
      height: '-1',
      windowFrom: '2026-05-01T10:00',
      windowTo: '2026-05-01T09:00',
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.name).toBeTruthy()
    expect(result.errors.width).toBeTruthy()
    expect(result.errors.height).toBeTruthy()
    expect(result.errors.windowTo).toBeTruthy()
  })

  it('отклоняет некорректный формат даты-времени', () => {
    const result = validateZoneDraft('zone-1', {
      ...zoneToDraftFields(validZone),
      windowFrom: '2026-05-01 09:00',
      windowTo: '2026-05-01T10:00',
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.windowFrom).toBeTruthy()
  })

  it('создаёт конфигурацию новой зоны из прямоугольника', () => {
    const created = createZoneConfigFromRect(
      { x: 4, y: 2, width: 6, height: 6 },
      {
        existingZones: [validZone],
        observationWindow: {
          from: '2026-05-01T09:00',
          to: '2026-05-01T09:30',
        },
      },
    )
    expect(created).toEqual({
      id: 'zone-2',
      name: 'Зона 2',
      rect: { x: 4, y: 2, width: 6, height: 6 },
      observationWindow: {
        from: '2026-05-01T09:00',
        to: '2026-05-01T09:30',
      },
    })
  })
})
