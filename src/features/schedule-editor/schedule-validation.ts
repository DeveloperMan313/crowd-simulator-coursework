import { formatZodIssues, type FormatIssue } from '@/models/documents'
import type { Diagnostic, DiagnosticCode } from '@/models/diagnostics'
import type { GroupEntity } from '@/models/group'
import type { MapEntity } from '@/models/map'
import { ScheduleSchema, type ScheduleEntity } from '@/models/schedule'
import { validateScheduleContext } from '@/models/validation'

const MISSING_LINK_CODES: ReadonlySet<DiagnosticCode> = new Set<DiagnosticCode>([
  'MISSING_MAP',
  'MISSING_GROUP',
  'MISSING_START_POINT',
  'MISSING_DESTINATION_POINT',
  'GROUP_BINDING_NOT_FOUND',
])

export interface ScheduleDraftContext {
  map: MapEntity | null | undefined
  groups: readonly GroupEntity[]
}

export interface ScheduleDraftAnalysis {
  schemaValid: boolean
  issues: FormatIssue[]
  diagnostics: Diagnostic[]
  unresolvedLinks: Diagnostic[]
  canSave: boolean
  saveBlockReasons: string[]
}

export function analyzeScheduleDraft(
  schedule: ScheduleEntity,
  context: ScheduleDraftContext,
): ScheduleDraftAnalysis {
  const parsed = ScheduleSchema.safeParse(schedule)
  const issues = parsed.success ? [] : formatZodIssues(parsed.error)

  let diagnostics: Diagnostic[] = []
  try {
    diagnostics = validateScheduleContext(schedule, context)
  } catch {
    // Промежуточный черновик может быть структурно неполным; его всё равно
    // блокирует проверка схемы, а контекстная проверка не должна ронять редактор.
  }

  const unresolvedLinks = diagnostics.filter((diagnostic) =>
    MISSING_LINK_CODES.has(diagnostic.code),
  )
  const saveBlockReasons: string[] = []

  if (unresolvedLinks.length > 0) {
    const first = unresolvedLinks[0]!
    const suffix =
      unresolvedLinks.length > 1
        ? ` (и ещё ${unresolvedLinks.length - 1})`
        : ''
    saveBlockReasons.push(`${first.message}${suffix}`)
  }
  if (issues.length > 0) {
    const first = issues[0]!
    saveBlockReasons.push(
      `${first.path ? `${first.path}: ` : ''}${first.message}`,
    )
  }

  return {
    schemaValid: parsed.success,
    issues,
    diagnostics,
    unresolvedLinks,
    canSave: parsed.success && unresolvedLinks.length === 0,
    saveBlockReasons,
  }
}

export function getScheduleSaveBlockMessage(
  analysis: ScheduleDraftAnalysis,
): string {
  const reason = analysis.saveBlockReasons[0]
  return reason
    ? `Сохранение расписания заблокировано: ${reason}`
    : 'Сохранение расписания заблокировано: исправьте невыбранные или отсутствующие ссылки'
}

export function validateScheduleNameInput(
  rawName: string,
): { ok: true; name: string } | { ok: false; message: string } {
  const name = rawName.trim()
  if (name.length === 0) {
    return { ok: false, message: 'Имя расписания не может быть пустым' }
  }
  if (name.length > 200) {
    return { ok: false, message: 'Имя расписания не должно превышать 200 символов' }
  }
  return { ok: true, name }
}
