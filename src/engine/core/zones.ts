import { z } from 'zod'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import { IdSchema, NameSchema } from '@/models/common'
import {
  ObservationWindowSchema,
  ZoneRectSchema,
} from '@/models/analytics'
import type { SimulationAnalyticsReportMetaInput } from './types'

export const SimulationZoneConfigSchema = z.strictObject({
  id: IdSchema,
  name: NameSchema,
  rect: ZoneRectSchema,
  observationWindow: ObservationWindowSchema,
})

const SimulationAnalyticsReportMetaSchema = z.strictObject({
  id: IdSchema.optional(),
  name: NameSchema.optional(),
})

export interface ZoneConfigParseIssue {
  readonly message: string
  readonly field?: string
}

export type ZoneConfigParseResult =
  | { readonly ok: true; readonly config: ZoneAnalyticsConfig }
  | { readonly ok: false; readonly issues: readonly ZoneConfigParseIssue[] }

export type ZoneConfigListParseResult =
  | { readonly ok: true; readonly zones: readonly ZoneAnalyticsConfig[] }
  | { readonly ok: false; readonly issues: readonly ZoneConfigParseIssue[] }

function schemaIssues(
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
  prefix?: string,
): ZoneConfigParseIssue[] {
  return issues.map((issue) => {
    const path = issue.path.map(String).join('.')
    const field = [prefix, path].filter((part) => part && part.length > 0).join('.')
    return {
      message: issue.message,
      ...(field.length > 0 ? { field } : {}),
    }
  })
}

function cloneConfig(config: ZoneAnalyticsConfig): ZoneAnalyticsConfig {
  return {
    id: config.id,
    name: config.name,
    rect: { ...config.rect },
    observationWindow: { ...config.observationWindow },
  }
}

/** Проверяет и нормализует конфигурацию зоны для запуска и команд Worker. */
export function parseSimulationZoneConfig(value: unknown): ZoneConfigParseResult {
  const result = SimulationZoneConfigSchema.safeParse(value)
  if (!result.success) {
    return { ok: false, issues: schemaIssues(result.error.issues) }
  }
  return { ok: true, config: cloneConfig(result.data) }
}

/** Проверяет начальный список зон и уникальность их ID. */
export function parseSimulationZones(value: unknown): ZoneConfigListParseResult {
  if (value === undefined) return { ok: true, zones: [] }
  if (!Array.isArray(value)) {
    return {
      ok: false,
      issues: [{ message: 'Список зон должен быть массивом', field: 'zones' }],
    }
  }
  const issues: ZoneConfigParseIssue[] = []
  const zones: ZoneAnalyticsConfig[] = []
  const seen = new Set<string>()
  value.forEach((item, index) => {
    const result = SimulationZoneConfigSchema.safeParse(item)
    if (!result.success) {
      issues.push(...schemaIssues(result.error.issues, `zones.${index}`))
      return
    }
    const config = cloneConfig(result.data)
    if (seen.has(config.id)) {
      issues.push({
        message: `Повторяющийся идентификатор зоны: ${config.id}`,
        field: `zones.${index}.id`,
      })
      return
    }
    seen.add(config.id)
    zones.push(config)
  })
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, zones }
}

export function isValidSimulationZoneId(value: unknown): value is string {
  return IdSchema.safeParse(value).success
}

export type ReportMetaParseResult =
  | { readonly ok: true; readonly meta: SimulationAnalyticsReportMetaInput }
  | { readonly ok: false; readonly message: string }

export function parseSimulationAnalyticsReportMeta(
  value: unknown,
): ReportMetaParseResult {
  if (value === undefined) return { ok: true, meta: {} }
  const result = SimulationAnalyticsReportMetaSchema.safeParse(value)
  if (!result.success) {
    return {
      ok: false,
      message:
        result.error.issues[0]?.message ?? 'Некорректные метаданные отчёта',
    }
  }
  return { ok: true, meta: result.data }
}
