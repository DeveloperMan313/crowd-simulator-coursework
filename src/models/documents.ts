import type { z } from 'zod'
import { AnalyticsSchema, type AnalyticsEntity } from './analytics'
import type { Diagnostic } from './diagnostics'
import { GroupSchema, type GroupEntity } from './group'
import { MapSchema, type MapEntity } from './map'
import { ScheduleSchema, type ScheduleEntity } from './schedule'

export const DOCUMENT_VERSION = 1
export const SUPPORTED_DOCUMENT_KINDS = ['map', 'group', 'schedule', 'analytics'] as const
export type DocumentKind = (typeof SUPPORTED_DOCUMENT_KINDS)[number]

export interface ExchangeDocumentMap {
  kind: 'map'
  version: typeof DOCUMENT_VERSION
  data: MapEntity
}

export interface ExchangeDocumentGroup {
  kind: 'group'
  version: typeof DOCUMENT_VERSION
  data: GroupEntity
}

export interface ExchangeDocumentSchedule {
  kind: 'schedule'
  version: typeof DOCUMENT_VERSION
  data: ScheduleEntity
}

export interface ExchangeDocumentAnalytics {
  kind: 'analytics'
  version: typeof DOCUMENT_VERSION
  data: AnalyticsEntity
}

export type ExchangeDocument =
  | ExchangeDocumentMap
  | ExchangeDocumentGroup
  | ExchangeDocumentSchedule
  | ExchangeDocumentAnalytics

export interface FormatIssue {
  path: string
  message: string
}

export type ExchangeFormatErrorCode =
  | 'INVALID_JSON'
  | 'INVALID_ENVELOPE'
  | 'UNSUPPORTED_KIND'
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_FORMAT'
  | 'DIAGNOSTICS_FAILED'

export interface ExchangeFormatError {
  code: ExchangeFormatErrorCode
  message: string
  issues?: FormatIssue[]
  diagnostics?: Diagnostic[]
}

export type ExchangeParseResult =
  | { ok: true; document: ExchangeDocument }
  | { ok: false; error: ExchangeFormatError }

export function formatZodIssues(error: z.ZodError): FormatIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isDocumentKind(value: unknown): value is DocumentKind {
  return typeof value === 'string' && (SUPPORTED_DOCUMENT_KINDS as readonly string[]).includes(value)
}

function parseData(
  kind: DocumentKind,
  data: unknown,
):
  | { ok: true; document: ExchangeDocument }
  | { ok: false; error: ExchangeFormatError } {
  switch (kind) {
    case 'map': {
      const result = MapSchema.safeParse(data)
      if (!result.success) {
        return {
          ok: false,
          error: {
            code: 'INVALID_FORMAT',
            message: 'Документ карты не прошёл проверку формата',
            issues: formatZodIssues(result.error),
          },
        }
      }
      return { ok: true, document: { kind: 'map', version: DOCUMENT_VERSION, data: result.data } }
    }
    case 'group': {
      const result = GroupSchema.safeParse(data)
      if (!result.success) {
        return {
          ok: false,
          error: {
            code: 'INVALID_FORMAT',
            message: 'Документ группы не прошёл проверку формата',
            issues: formatZodIssues(result.error),
          },
        }
      }
      return { ok: true, document: { kind: 'group', version: DOCUMENT_VERSION, data: result.data } }
    }
    case 'schedule': {
      const result = ScheduleSchema.safeParse(data)
      if (!result.success) {
        return {
          ok: false,
          error: {
            code: 'INVALID_FORMAT',
            message: 'Документ расписания не прошёл проверку формата',
            issues: formatZodIssues(result.error),
          },
        }
      }
      return {
        ok: true,
        document: { kind: 'schedule', version: DOCUMENT_VERSION, data: result.data },
      }
    }
    case 'analytics': {
      const result = AnalyticsSchema.safeParse(data)
      if (!result.success) {
        return {
          ok: false,
          error: {
            code: 'INVALID_FORMAT',
            message: 'Документ аналитики не прошёл проверку формата',
            issues: formatZodIssues(result.error),
          },
        }
      }
      return {
        ok: true,
        document: { kind: 'analytics', version: DOCUMENT_VERSION, data: result.data },
      }
    }
  }
}

export function parseExchangeDocument(input: unknown): ExchangeParseResult {
  let raw: unknown = input

  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input) as unknown
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'INVALID_JSON',
          message: `Файл не является корректным JSON: ${
            error instanceof Error ? error.message : 'ошибка разбора'
          }`,
        },
      }
    }
  }

  if (!isRecord(raw)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_ENVELOPE',
        message: 'Ожидается JSON-объект вида { kind, version, data }',
      },
    }
  }

  if (!isDocumentKind(raw.kind)) {
    return {
      ok: false,
      error: {
        code: 'UNSUPPORTED_KIND',
        message: `Неизвестный тип документа: ${JSON.stringify(raw.kind)}. Поддерживаются: ${SUPPORTED_DOCUMENT_KINDS.join(', ')}`,
      },
    }
  }

  if (raw.version !== DOCUMENT_VERSION) {
    const versionLabel = raw.version === undefined ? 'отсутствует' : JSON.stringify(raw.version)
    return {
      ok: false,
      error: {
        code: 'UNSUPPORTED_VERSION',
        message: `Документ типа «${raw.kind}» имеет неподдерживаемую версию (${versionLabel}); поддерживается только версия ${DOCUMENT_VERSION}. Миграции старых версий пока не предусмотрены.`,
      },
    }
  }

  if (!Object.prototype.hasOwnProperty.call(raw, 'data')) {
    return {
      ok: false,
      error: {
        code: 'INVALID_FORMAT',
        message: `В документе типа «${raw.kind}» отсутствует поле data`,
        issues: [{ path: 'data', message: 'Обязательное поле отсутствует' }],
      },
    }
  }

  return parseData(raw.kind, raw.data)
}

export function createMapDocument(map: MapEntity): ExchangeDocumentMap {
  return { kind: 'map', version: DOCUMENT_VERSION, data: MapSchema.parse(map) }
}

export function createGroupDocument(group: GroupEntity): ExchangeDocumentGroup {
  return { kind: 'group', version: DOCUMENT_VERSION, data: GroupSchema.parse(group) }
}

export function createScheduleDocument(schedule: ScheduleEntity): ExchangeDocumentSchedule {
  return { kind: 'schedule', version: DOCUMENT_VERSION, data: ScheduleSchema.parse(schedule) }
}

export function createAnalyticsDocument(analytics: AnalyticsEntity): ExchangeDocumentAnalytics {
  return { kind: 'analytics', version: DOCUMENT_VERSION, data: AnalyticsSchema.parse(analytics) }
}

export function serializeExchangeDocument(document: ExchangeDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`
}
