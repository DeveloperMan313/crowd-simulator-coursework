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

export interface LocalDateParts {
  year: number
  month: number
  day: number
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function formatYear(year: number): string {
  if (year >= 0 && year <= 9999) return String(year).padStart(4, '0')
  const sign = year < 0 ? '-' : '+'
  return `${sign}${String(Math.abs(year)).padStart(6, '0')}`
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28
  if ([4, 6, 9, 11].includes(month)) return 30
  return 31
}

/** Дни от 1970-01-01 по проспективному григорианскому календарю без часового пояса. */
function daysFromCivil(year: number, month: number, day: number): number {
  const adjustedYear = year - (month <= 2 ? 1 : 0)
  const era = Math.floor(adjustedYear / 400)
  const yearOfEra = adjustedYear - era * 400
  const shiftedMonth = month + (month > 2 ? -3 : 9)
  const dayOfYear = Math.floor((153 * shiftedMonth + 2) / 5) + day - 1
  const dayOfEra =
    yearOfEra * 365 +
    Math.floor(yearOfEra / 4) -
    Math.floor(yearOfEra / 100) +
    dayOfYear
  return era * 146097 + dayOfEra - 719468
}

function civilFromDays(epochDay: number): LocalDateParts {
  const shifted = epochDay + 719468
  const era = Math.floor(shifted / 146097)
  const dayOfEra = shifted - era * 146097
  const yearOfEra = Math.floor(
    (dayOfEra -
      Math.floor(dayOfEra / 1460) +
      Math.floor(dayOfEra / 36524) -
      Math.floor(dayOfEra / 146096)) /
      365,
  )
  let year = yearOfEra + era * 400
  const dayOfYear =
    dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100))
  const shiftedMonth = Math.floor((5 * dayOfYear + 2) / 153)
  const day = dayOfYear - Math.floor((153 * shiftedMonth + 2) / 5) + 1
  const month = shiftedMonth + (shiftedMonth < 10 ? 3 : -9)
  if (month <= 2) year += 1
  return { year, month, day }
}

export function localDatePartsFromEpochDay(epochDay: number): LocalDateParts {
  return civilFromDays(epochDay)
}

export function isValidLocalDate(value: string): boolean {
  const match = LOCAL_DATE_RE.exec(value)
  if (!match) return false

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1) return false
  return day <= daysInMonth(year, month)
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
  return daysFromCivil(year, month, day)
}

export function dateFromEpochDay(epochDay: number): string {
  const { year, month, day } = civilFromDays(epochDay)
  return `${formatYear(year)}-${pad2(month)}-${pad2(day)}`
}

export function addDaysToDate(value: string, days: number): string {
  return dateFromEpochDay(epochDayFromDate(value) + days)
}

/** День недели: 1 — понедельник, 7 — воскресенье. */
export function weekdayFromEpochDay(epochDay: number): number {
  return (((epochDay + 3) % 7) + 7) % 7 + 1
}

export function weekdayFromDate(value: string): number {
  return weekdayFromEpochDay(epochDayFromDate(value))
}

export function parseLocalDateTime(value: string): number {
  const match = LOCAL_DATE_TIME_RE.exec(value)
  if (!match || !isValidLocalDate(match[1]!) || !isValidLocalTime(match[2]!)) {
    throw new RangeError(`Некорректные дата и время: ${value}`)
  }
  return epochDayFromDate(match[1]!) * MS_PER_DAY + timeToMinutes(match[2]!) * 60 * 1000
}

/** Возвращает null вместо исключения, если строка не является корректной датой-временем. */
export function tryParseLocalDateTime(value: string): number | null {
  if (!isValidLocalDateTime(value)) return null
  return parseLocalDateTime(value)
}

export function formatLocalDateTime(ms: number): string {
  const epochDay = Math.floor(ms / MS_PER_DAY)
  const millisecondsInDay = ms - epochDay * MS_PER_DAY
  const totalMinutes = Math.floor(millisecondsInDay / 60000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${dateFromEpochDay(epochDay)}T${pad2(hours)}:${pad2(minutes)}`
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
