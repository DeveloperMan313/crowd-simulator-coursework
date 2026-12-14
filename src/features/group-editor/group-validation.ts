import { AgentSchema, type Agent } from '@/models/group'

export interface MemberFormValues {
  fullName: string
  radiusM: string
  maxSpeedMps: string
  accelerationMps2: string
}

export type MemberField = keyof MemberFormValues

export type MemberValidationResult =
  | { ok: true; member: Omit<Agent, 'id'> }
  | { ok: false; errors: Partial<Record<MemberField, string>> }

function parseNumberInput(value: string): number {
  if (value.trim() === '') return Number.NaN
  return Number(value)
}

/**
 * Проверяет ручные значения участника. Диапазоны генерации (радиус 0.20–0.35 м,
 * скорость 1.0–1.8 м/с) здесь не ограничивают ввод: по контракту параметры
 * должны быть строго положительными и конечными.
 */
export function validateMemberForm(values: MemberFormValues): MemberValidationResult {
  const errors: Partial<Record<MemberField, string>> = {}
  const fullName = values.fullName.trim()
  if (fullName.length === 0) {
    errors.fullName = 'ФИО не может быть пустым'
  } else if (fullName.length > 300) {
    errors.fullName = 'ФИО не должно превышать 300 символов'
  }

  const radiusM = parseNumberInput(values.radiusM)
  const maxSpeedMps = parseNumberInput(values.maxSpeedMps)
  const accelerationMps2 = parseNumberInput(values.accelerationMps2)

  if (!Number.isFinite(radiusM) || radiusM <= 0) {
    errors.radiusM = 'Радиус должен быть положительным конечным числом'
  }
  if (!Number.isFinite(maxSpeedMps) || maxSpeedMps <= 0) {
    errors.maxSpeedMps = 'Максимальная скорость должна быть положительным конечным числом'
  }
  if (!Number.isFinite(accelerationMps2) || accelerationMps2 <= 0) {
    errors.accelerationMps2 = 'Ускорение должно быть положительным конечным числом'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  const candidate: Omit<Agent, 'id'> = {
    fullName,
    radiusM,
    maxSpeedMps,
    accelerationMps2,
  }
  // Дополнительно сверяемся со схемой модели, чтобы не разойтись с хранилищем.
  const parsed = AgentSchema.safeParse({ id: 'validation-placeholder', ...candidate })
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0]
      if (
        field === 'fullName' ||
        field === 'radiusM' ||
        field === 'maxSpeedMps' ||
        field === 'accelerationMps2'
      ) {
        if (!errors[field]) errors[field] = issue.message
      }
    }
    return { ok: false, errors }
  }
  return {
    ok: true,
    member: {
      fullName: parsed.data.fullName,
      radiusM: parsed.data.radiusM,
      maxSpeedMps: parsed.data.maxSpeedMps,
      accelerationMps2: parsed.data.accelerationMps2,
    },
  }
}

export function validateGroupNameInput(
  rawName: string,
): { ok: true; name: string } | { ok: false; message: string } {
  const name = rawName.trim()
  if (name.length === 0) {
    return { ok: false, message: 'Имя группы не может быть пустым' }
  }
  if (name.length > 200) {
    return { ok: false, message: 'Имя группы не должно превышать 200 символов' }
  }
  return { ok: true, name }
}

export function memberToFormValues(member: Agent): MemberFormValues {
  return {
    fullName: member.fullName,
    radiusM: String(member.radiusM),
    maxSpeedMps: String(member.maxSpeedMps),
    accelerationMps2: String(member.accelerationMps2),
  }
}
