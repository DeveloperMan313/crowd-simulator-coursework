import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import {
  ObservationWindowSchema,
  ZoneRectSchema,
} from '@/models/analytics'
import { NameSchema } from '@/models/common'
import { nextZoneId, type ZoneRect } from './geometry'

export interface ZoneDraftFields {
  readonly name: string
  readonly x: string
  readonly y: string
  readonly width: string
  readonly height: string
  readonly windowFrom: string
  readonly windowTo: string
}

export type ZoneFieldKey = keyof ZoneDraftFields

export type ZoneFieldErrors = Partial<Record<ZoneFieldKey, string>>

export type ZoneDraftValidationResult =
  | { readonly ok: true; readonly config: ZoneAnalyticsConfig }
  | { readonly ok: false; readonly errors: ZoneFieldErrors }

function parseNumber(value: string): number {
  if (value.trim() === '') return Number.NaN
  return Number(value)
}

export function zoneToDraftFields(zone: ZoneAnalyticsConfig): ZoneDraftFields {
  return {
    name: zone.name,
    x: String(zone.rect.x),
    y: String(zone.rect.y),
    width: String(zone.rect.width),
    height: String(zone.rect.height),
    windowFrom: zone.observationWindow.from,
    windowTo: zone.observationWindow.to,
  }
}

export function validateZoneDraft(
  zoneId: string,
  fields: ZoneDraftFields,
): ZoneDraftValidationResult {
  const errors: ZoneFieldErrors = {}

  const nameResult = NameSchema.safeParse(fields.name)
  if (!nameResult.success) {
    errors.name =
      nameResult.error.issues[0]?.message ??
      'Имя зоны не может быть пустым или длиннее 200 символов'
  }

  const rectResult = ZoneRectSchema.safeParse({
    x: parseNumber(fields.x),
    y: parseNumber(fields.y),
    width: parseNumber(fields.width),
    height: parseNumber(fields.height),
  })
  if (!rectResult.success) {
    for (const issue of rectResult.error.issues) {
      const key = issue.path[0]
      if (
        key === 'x' ||
        key === 'y' ||
        key === 'width' ||
        key === 'height'
      ) {
        if (!errors[key]) errors[key] = issue.message
      }
    }
  }

  const windowResult = ObservationWindowSchema.safeParse({
    from: fields.windowFrom.trim(),
    to: fields.windowTo.trim(),
  })
  if (!windowResult.success) {
    for (const issue of windowResult.error.issues) {
      const key = issue.path[0]
      if (key === 'from') {
        errors.windowFrom ??= issue.message
      } else if (key === 'to') {
        errors.windowTo ??= issue.message
      } else {
        errors.windowTo ??= issue.message
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }
  if (!nameResult.success || !rectResult.success || !windowResult.success) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    config: {
      id: zoneId,
      name: nameResult.data,
      rect: rectResult.data,
      observationWindow: windowResult.data,
    },
  }
}

export interface CreateZoneFromRectOptions {
  readonly existingZones: readonly ZoneAnalyticsConfig[]
  readonly observationWindow: {
    readonly from: string
    readonly to: string
  }
  readonly name?: string
}

export function createZoneConfigFromRect(
  rect: ZoneRect,
  options: CreateZoneFromRectOptions,
): ZoneAnalyticsConfig {
  const id = nextZoneId(options.existingZones)
  const suffix = id.startsWith('zone-') ? id.slice('zone-'.length) : ''
  const name = (options.name ?? `Зона ${suffix || id}`).trim()
  return {
    id,
    name,
    rect: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    },
    observationWindow: {
      from: options.observationWindow.from,
      to: options.observationWindow.to,
    },
  }
}
