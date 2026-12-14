import { z } from 'zod'

const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const LOCAL_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const LOCAL_DATE_TIME_RE = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)$/

const MINUTES_PER_DAY = 24 * 60
const MS_PER_DAY = MINUTES_PER_DAY * 60 * 1000

export const LocalDateSchema = z
  .string()
  .refine(isValidLocalDate, 'Ожидается корректная дата в формате ГГГГ-ММ-ДД')

export const LocalTimeSchema = z
  .string()
  .refine(isValidLocalTime, 'Ожидается корректное время в 24-часовом формате ЧЧ:ММ')

export const LocalDateTimeSchema = z
  .string()
  .refine(isValidLocalDateTime, 'Ожидается корректная дата и время в формате ГГГГ-ММ-ДДTЧЧ:ММ')

export function isValidLocalDate(value: string): boolean {
  const match = LOCAL_DATE_RE.exec(value)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false

  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

export function isValidLocalTime(value: string): boolean {
  const match = LOCAL_TIME_RE.exec(value)
  return match !== null
}

export function isValidLocalDateTime(value: string): boolean {
  const match = LOCAL_DATE_TIME_RE.exec(value)
  return match !== null && isValidLocalDate(match[1]!) && isValidLocalTime(match[2]!)
}

/** Переводит дату в номер дня от 1970-01-01 без учёта часового пояса. */
export function epochDayFromDate(value: string): number {
  if (!isValidLocalDate(value)) {
    throw new RangeError(`Некорректная дата: ${value}`)
  }
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY)
}

export function dateFromEpochDay(epochDay: number): string {
  return new Date(epochDay * MS_PER_DAY).toISOString().slice(0, 10)
}

export function addDaysToDate(value: string, days: number): string {
  return dateFromEpochDay(epochDayFromDate(value) + days)
}

/** День недели: 1 — понедельник, 7 — воскресенье. */
export function weekdayFromDate(value: string): number {
  const epochDay = epochDayFromDate(value)
  const dayOfWeek = new Date(epochDay * MS_PER_DAY).getUTCDay()
  return ((dayOfWeek + 6) % 7) + 1
}

export function parseLocalDateTime(value: string): number {
  const match = LOCAL_DATE_TIME_RE.exec(value)
  if (!match || !isValidLocalDate(match[1]!) || !isValidLocalTime(match[2]!)) {
    throw new RangeError(`Некорректные дата и время: ${value}`)
  }
  const [year, month, day] = match[1]!.split('-').map(Number) as [number, number, number]
  const [hours, minutes] = match[2]!.split(':').map(Number) as [number, number]
  return Date.UTC(year, month - 1, day, hours, minutes)
}

export function formatLocalDateTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16)
}

export function timeToMinutes(value: string): number {
  const match = LOCAL_TIME_RE.exec(value)
  if (!match) {
    throw new RangeError(`Некорректное время: ${value}`)
  }
  return Number(match[1]!) * 60 + Number(match[2]!)
}

export function dateTimeAtMinutes(date: string, minutes: number): number {
  return epochDayFromDate(date) * MS_PER_DAY + minutes * 60 * 1000
}

export function datePartOfLocalDateTime(value: string): string {
  if (!isValidLocalDateTime(value)) {
    throw new RangeError(`Некорректные дата и время: ${value}`)
  }
  return value.slice(0, 10)
}
