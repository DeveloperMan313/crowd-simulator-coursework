import { z } from 'zod'

export const IdSchema = z
  .string()
  .min(1, 'Идентификатор не может быть пустым')
  .refine((value) => value.trim().length > 0, 'Идентификатор не может состоять из пробелов')

export const NameSchema = z.string().trim().min(1, 'Имя не может быть пустым').max(200)

export const FiniteNumberSchema = z.number().finite()

export const PositiveNumberSchema = FiniteNumberSchema.gt(0)

export const NonNegativeNumberSchema = FiniteNumberSchema.gte(0)

export const Vec2Schema = z.strictObject({
  x: FiniteNumberSchema,
  y: FiniteNumberSchema,
})

export type Vec2 = z.output<typeof Vec2Schema>

export interface DuplicateCheckContext {
  addIssue(issue: { code: 'custom'; path: (string | number)[]; message: string }): void
}

export function addDuplicateIdIssues(
  items: readonly { id: string }[],
  ctx: DuplicateCheckContext,
  pathPrefix: (string | number)[],
  label: string,
): void {
  const seen = new Set<string>()
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      ctx.addIssue({
        code: 'custom',
        path: [...pathPrefix, index, 'id'],
        message: `Повторяющийся идентификатор в списке «${label}»: ${item.id}`,
      })
    }
    seen.add(item.id)
  })
}
