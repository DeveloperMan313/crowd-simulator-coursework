import { CrowdrecFormatError, type SnapshotKind } from '@/engine/recording'
import { formatLocalDateTime } from '@/models/time'

const KIND_LABELS: Readonly<Record<SnapshotKind, string>> = {
  initial: 'начальный',
  interval: 'интервал',
  final: 'финальный',
  manual: 'пауза',
}

export function formatSnapshotKind(kind: SnapshotKind): string {
  return KIND_LABELS[kind]
}

export function formatNumber(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '—'
}

/** Локальное модельное дата-время с секундами (формат карточки — до минут). */
export function formatModelDateTime(ms: number): string {
  if (!Number.isFinite(ms)) return '—'
  const minuteMs = Math.floor(ms / 60000) * 60000
  const seconds = Math.floor((ms - minuteMs) / 1000)
  return `${formatLocalDateTime(minuteMs)}:${String(seconds).padStart(2, '0')}`
}

export function formatElapsedSeconds(ms: number): string {
  if (!Number.isFinite(ms)) return '—'
  return (Math.max(0, ms) / 1000).toFixed(2)
}

export function formatModelDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00.00'
  const totalSeconds = ms / 1000
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds - minutes * 60
  return `${minutes}:${seconds.toFixed(2).padStart(5, '0')}`
}

const ERROR_LABELS: Readonly<Record<string, string>> = {
  INVALID_INPUT: 'Передан неподдерживаемый источник данных',
  INVALID_MAGIC: 'Файл не является записью .crowdrec',
  UNSUPPORTED_VERSION: 'Версия записи не поддерживается',
  UNSUPPORTED_FLAGS: 'Запись использует неподдерживаемые флаги',
  INVALID_HEADER: 'Повреждён заголовок записи',
  TRUNCATED: 'Файл записи обрезан',
  INVALID_SIZES: 'Размеры разделов записи не согласованы',
  INVALID_METADATA: 'Повреждены или некорректны метаданные записи',
  INVALID_DIRECTORY: 'Повреждён каталог снимков',
  CORRUPTED_DATA: 'Данные записи повреждены',
  INVALID_SNAPSHOT: 'Повреждён один из снимков записи',
  LIMIT_EXCEEDED: 'Размер распаковываемого блока превышает допустимый предел',
}

export function formatRecordingError(error: unknown): string {
  if (error instanceof CrowdrecFormatError) {
    const label = ERROR_LABELS[error.code] ?? 'Ошибка формата записи'
    return error.message ? `${label}: ${error.message}` : label
  }
  if (error instanceof Error && error.message) {
    return `Не удалось прочитать запись: ${error.message}`
  }
  return 'Не удалось прочитать запись .crowdrec'
}
