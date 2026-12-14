import { z } from 'zod'
import { IdSchema, NameSchema, PositiveNumberSchema, addDuplicateIdIssues } from './common'
import { FILTER_MAX_LENGTH, getFilterExpressionError } from './filter'
import {
  LocalDateSchema,
  LocalDateTimeSchema,
  LocalTimeSchema,
  isValidLocalDateTime,
  isValidLocalTime,
  parseLocalDateTime,
  timeToMinutes,
} from './time'

export const DEFAULT_PATH_TIME_MARGIN = 1.2

export const ExperimentPeriodSchema = z
  .strictObject({
    start: LocalDateTimeSchema,
    end: LocalDateTimeSchema,
  })
  .superRefine((period, ctx) => {
    if (
      isValidLocalDateTime(period.start) &&
      isValidLocalDateTime(period.end) &&
      parseLocalDateTime(period.start) >= parseLocalDateTime(period.end)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'Конец эксперимента должен быть позже начала',
      })
    }
  })

export const ScheduleSettingsSchema = z.strictObject({
  pathTimeMargin: PositiveNumberSchema.default(DEFAULT_PATH_TIME_MARGIN),
})

export const FilterExpressionSchema = z
  .string()
  .min(1, 'Выражение фильтра не может быть пустым')
  .max(FILTER_MAX_LENGTH)
  .superRefine((expression, ctx) => {
    const error = getFilterExpressionError(expression)
    if (error) {
      ctx.addIssue({ code: 'custom', message: error })
    }
  })

export const WeekdaySchema = z.number().int().min(1).max(7)

export const RecurrenceRuleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('date'),
    date: LocalDateSchema,
  }),
  z.strictObject({
    kind: z.literal('daily'),
  }),
  z
    .strictObject({
      kind: z.literal('weekdays'),
      weekdays: z.array(WeekdaySchema).min(1),
    })
    .superRefine((rule, ctx) => {
      const seen = new Set<number>()
      rule.weekdays.forEach((weekday, index) => {
        if (seen.has(weekday)) {
          ctx.addIssue({
            code: 'custom',
            path: ['weekdays', index],
            message: `День недели ${weekday} указан повторно`,
          })
        }
        seen.add(weekday)
      })
    }),
  z
    .strictObject({
      kind: z.literal('dateRange'),
      startDate: LocalDateSchema,
      endDate: LocalDateSchema,
    })
    .superRefine((rule, ctx) => {
      if (rule.startDate > rule.endDate) {
        ctx.addIssue({
          code: 'custom',
          path: ['endDate'],
          message: 'Конец диапазона дат не может быть раньше начала',
        })
      }
    }),
  z.strictObject({
    kind: z.literal('filter'),
    expression: FilterExpressionSchema,
  }),
])

export const TimeWindowSchema = z
  .strictObject({
    /** Начало интервала пребывания в 24-часовом формате. */
    start: LocalTimeSchema,
    /** Конец интервала; меньше начала означает переход через полночь. */
    end: LocalTimeSchema,
  })
  .superRefine((interval, ctx) => {
    if (
      isValidLocalTime(interval.start) &&
      isValidLocalTime(interval.end) &&
      timeToMinutes(interval.start) === timeToMinutes(interval.end)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'Начало и конец интервала не должны совпадать',
      })
    }
  })

export const GroupBindingSchema = z.strictObject({
  groupId: IdSchema,
  startPointId: IdSchema,
  /** Число активных участников — первые N по сохранённому порядку группы. */
  count: z.number().int().min(1),
})

export const ScheduleRecordSchema = z.strictObject({
  id: IdSchema,
  groupId: IdSchema,
  destinationPointId: IdSchema,
  interval: TimeWindowSchema,
  rule: RecurrenceRuleSchema,
})

export const ScheduleSchema = z
  .strictObject({
    id: IdSchema,
    name: NameSchema,
    mapId: IdSchema,
    experiment: ExperimentPeriodSchema,
    groupBindings: z.array(GroupBindingSchema),
    records: z.array(ScheduleRecordSchema),
    settings: ScheduleSettingsSchema.default({ pathTimeMargin: DEFAULT_PATH_TIME_MARGIN }),
  })
  .superRefine((schedule, ctx) => {
    addDuplicateIdIssues(schedule.records, ctx, ['records'], 'записи расписания')

    const bindingGroupIds = new Set<string>()
    schedule.groupBindings.forEach((binding, index) => {
      if (bindingGroupIds.has(binding.groupId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['groupBindings', index, 'groupId'],
          message: `Группа ${binding.groupId} уже привязана к расписанию`,
        })
      }
      bindingGroupIds.add(binding.groupId)
    })

    schedule.records.forEach((record, index) => {
      if (!bindingGroupIds.has(record.groupId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['records', index, 'groupId'],
          message: `Запись ссылается на группу ${record.groupId}, отсутствующую в привязках расписания`,
        })
      }
    })
  })

export type ExperimentPeriod = z.output<typeof ExperimentPeriodSchema>
export type ScheduleSettings = z.output<typeof ScheduleSettingsSchema>
export type FilterExpression = z.output<typeof FilterExpressionSchema>
export type RecurrenceRule = z.output<typeof RecurrenceRuleSchema>
export type TimeWindow = z.output<typeof TimeWindowSchema>
export type GroupBinding = z.output<typeof GroupBindingSchema>
export type ScheduleRecord = z.output<typeof ScheduleRecordSchema>
export type ScheduleEntity = z.output<typeof ScheduleSchema>
