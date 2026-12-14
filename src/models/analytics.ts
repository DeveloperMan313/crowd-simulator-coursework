import { z } from 'zod'
import { FiniteNumberSchema, IdSchema, NameSchema, NonNegativeNumberSchema, PositiveNumberSchema } from './common'
import { ExperimentPeriodSchema } from './schedule'
import { LocalDateTimeSchema, isValidLocalDateTime, parseLocalDateTime } from './time'
import { addDuplicateIdIssues } from './common'

export const ZoneRectSchema = z.strictObject({
  x: FiniteNumberSchema,
  y: FiniteNumberSchema,
  width: PositiveNumberSchema,
  height: PositiveNumberSchema,
})

export const ObservationWindowSchema = z
  .strictObject({
    from: LocalDateTimeSchema,
    to: LocalDateTimeSchema,
  })
  .superRefine((window, ctx) => {
    if (
      isValidLocalDateTime(window.from) &&
      isValidLocalDateTime(window.to) &&
      parseLocalDateTime(window.from) >= parseLocalDateTime(window.to)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'Конец окна наблюдения должен быть позже начала',
      })
    }
  })

export const ZoneMetricsSchema = z.strictObject({
  /** Средняя плотность, чел/м². */
  averageDensity: NonNegativeNumberSchema,
  /** Пиковая плотность, чел/м². */
  peakDensity: NonNegativeNumberSchema,
  completedVisits: z.number().int().nonnegative(),
  /** Длительности завершённых посещений в секундах; временные ряды не хранятся. */
  completedVisitDurationsS: z.array(NonNegativeNumberSchema),
  entrances: z.number().int().nonnegative(),
  exits: z.number().int().nonnegative(),
  /** Средняя скорость пребывающих в зоне, м/с. */
  averageSpeedMps: NonNegativeNumberSchema,
})

export const AnalyticsZoneSchema = z
  .strictObject({
    id: IdSchema,
    name: NameSchema,
    rect: ZoneRectSchema,
    observationWindow: ObservationWindowSchema,
    metrics: ZoneMetricsSchema,
  })
  .superRefine((zone, ctx) => {
    const { metrics } = zone
    if (metrics.completedVisits !== metrics.completedVisitDurationsS.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['metrics', 'completedVisitDurationsS'],
        message: 'Число длительностей завершённых посещений должно совпадать с completedVisits',
      })
    }
    if (metrics.completedVisits > metrics.entrances) {
      ctx.addIssue({
        code: 'custom',
        path: ['metrics', 'completedVisits'],
        message: 'Завершённых посещений не может быть больше числа входов',
      })
    }
    if (metrics.completedVisits > metrics.exits) {
      ctx.addIssue({
        code: 'custom',
        path: ['metrics', 'completedVisits'],
        message: 'Завершённых посещений не может быть больше числа выходов',
      })
    }
  })

export const AnalyticsSchema = z
  .strictObject({
    id: IdSchema,
    name: NameSchema,
    mapId: IdSchema,
    period: ExperimentPeriodSchema,
    zones: z.array(AnalyticsZoneSchema),
  })
  .superRefine((analytics, ctx) => {
    addDuplicateIdIssues(analytics.zones, ctx, ['zones'], 'зоны аналитики')
  })

export type ZoneMetrics = z.output<typeof ZoneMetricsSchema>
export type AnalyticsZone = z.output<typeof AnalyticsZoneSchema>
export type AnalyticsEntity = z.output<typeof AnalyticsSchema>
