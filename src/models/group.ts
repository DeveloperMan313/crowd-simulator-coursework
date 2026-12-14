import { z } from 'zod'
import {
  IdSchema,
  NameSchema,
  PositiveNumberSchema,
  addDuplicateIdIssues,
} from './common'

export const AgentSchema = z.strictObject({
  id: IdSchema,
  fullName: z.string().trim().min(1, 'ФИО не может быть пустым').max(300),
  /** Радиус агента в метрах. */
  radiusM: PositiveNumberSchema,
  /** Максимальная скорость в метрах в секунду. */
  maxSpeedMps: PositiveNumberSchema,
  /** Максимальное ускорение в метрах в секунду в квадрате. */
  accelerationMps2: PositiveNumberSchema,
})

export const GroupSchema = z
  .strictObject({
    id: IdSchema,
    name: NameSchema,
    members: z.array(AgentSchema),
  })
  .superRefine((group, ctx) => {
    addDuplicateIdIssues(group.members, ctx, ['members'], 'участники группы')
  })

export type Agent = z.output<typeof AgentSchema>
export type GroupEntity = z.output<typeof GroupSchema>

/**
 * Возвращает первых N участников сохранённого порядка, не изменяя группу.
 * Если N больше состава, возвращаются все участники; это отдельно выявляется
 * контекстной проверкой расписания.
 */
export function selectActiveMembers(group: GroupEntity, count: number): Agent[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('Число активных участников должно быть неотрицательным целым числом')
  }
  return group.members.slice(0, count)
}
