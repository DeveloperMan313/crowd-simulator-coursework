import { z } from 'zod'
import { FiniteNumberSchema, NonNegativeNumberSchema, PositiveNumberSchema } from './common'

/** Параметры модели по умолчанию. Применённые значения фиксируются на время эксперимента. */
export const ModelSettingsSchema = z.strictObject({
  seed: z.number().int().finite().default(0),
  stepFrequencyHz: PositiveNumberSchema.default(30),
  cellSizeM: PositiveNumberSchema.default(0.2),
  neighborRadiusM: PositiveNumberSchema.default(2),
  /** Сосед участвует в согласовании строго при отклонении меньше этого угла. */
  neighborAngleDeg: FiniteNumberSchema.gt(0).lt(180).default(30),
  followWeight: NonNegativeNumberSchema.default(1),
  separationWeight: NonNegativeNumberSchema.default(1),
  overlapToleranceM: NonNegativeNumberSchema.default(0.02),
  collisionIterations: z.number().int().positive().default(3),
  /** Запас времени пути в формуле заблаговременного отправления. */
  pathTimeMargin: PositiveNumberSchema.default(1.2),
  roomCapacity: z.number().int().positive().default(500),
  roomThroughput: PositiveNumberSchema.default(2),
})

export type ModelSettings = z.output<typeof ModelSettingsSchema>

export const DEFAULT_MODEL_SETTINGS: ModelSettings = ModelSettingsSchema.parse({})
