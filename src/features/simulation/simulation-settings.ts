import type { SimulationSettingsInput } from '@/engine/core'
import { DEFAULT_PATH_TIME_MARGIN } from '@/models/schedule'
import { DEFAULT_MODEL_SETTINGS } from '@/models/settings'

export const MODEL_SETTING_KEYS = [
  'seed',
  'stepFrequencyHz',
  'cellSizeM',
  'neighborRadiusM',
  'neighborAngleDeg',
  'followWeight',
  'separationWeight',
  'overlapToleranceM',
  'collisionIterations',
  'pathTimeMargin',
] as const

export type ModelSettingKey = (typeof MODEL_SETTING_KEYS)[number]

export type ModelSettingsDraft = Record<ModelSettingKey, string>

export interface ModelSettingField {
  readonly key: ModelSettingKey
  readonly label: string
  readonly hint?: string
  readonly step: string
  readonly min?: string
  readonly max?: string
}

export const MODEL_SETTING_FIELDS: readonly ModelSettingField[] = [
  {
    key: 'seed',
    label: 'Seed',
    hint: 'Целое число; одинаковые данные и seed дают одинаковый расчёт.',
    step: '1',
  },
  {
    key: 'stepFrequencyHz',
    label: 'Частота шагов, Гц',
    hint: 'Фиксированный шаг модели, по умолчанию 30 Гц.',
    step: 'any',
    min: '0',
  },
  {
    key: 'cellSizeM',
    label: 'Размер ячейки, м',
    hint: 'Шаг Flow Field, по умолчанию 0,20 м.',
    step: 'any',
    min: '0',
  },
  {
    key: 'neighborRadiusM',
    label: 'Радиус согласования, м',
    hint: 'Соседи в радиусе, по умолчанию 2 м.',
    step: 'any',
    min: '0',
  },
  {
    key: 'neighborAngleDeg',
    label: 'Угол согласования, °',
    hint: 'Сосед участвует строго при отклонении меньше 30°.',
    step: 'any',
    min: '0',
    max: '180',
  },
  {
    key: 'followWeight',
    label: 'Вес следования',
    hint: 'По умолчанию 1.',
    step: 'any',
    min: '0',
  },
  {
    key: 'separationWeight',
    label: 'Вес разделения',
    hint: 'По умолчанию 1.',
    step: 'any',
    min: '0',
  },
  {
    key: 'overlapToleranceM',
    label: 'Допуск пересечения, м',
    hint: 'По умолчанию 0,02 м.',
    step: 'any',
    min: '0',
  },
  {
    key: 'collisionIterations',
    label: 'Число итераций',
    hint: 'Итерации разрешения пересечений, по умолчанию 3.',
    step: '1',
    min: '1',
  },
  {
    key: 'pathTimeMargin',
    label: 'Запас времени пути',
    hint: 'Начальное значение берётся из расписания (1,2); правка действует только на запуск.',
    step: 'any',
    min: '0',
  },
]

export function createDefaultSettingsDraft(
  pathTimeMargin: number = DEFAULT_PATH_TIME_MARGIN,
): ModelSettingsDraft {
  return {
    seed: String(DEFAULT_MODEL_SETTINGS.seed),
    stepFrequencyHz: String(DEFAULT_MODEL_SETTINGS.stepFrequencyHz),
    cellSizeM: String(DEFAULT_MODEL_SETTINGS.cellSizeM),
    neighborRadiusM: String(DEFAULT_MODEL_SETTINGS.neighborRadiusM),
    neighborAngleDeg: String(DEFAULT_MODEL_SETTINGS.neighborAngleDeg),
    followWeight: String(DEFAULT_MODEL_SETTINGS.followWeight),
    separationWeight: String(DEFAULT_MODEL_SETTINGS.separationWeight),
    overlapToleranceM: String(DEFAULT_MODEL_SETTINGS.overlapToleranceM),
    collisionIterations: String(DEFAULT_MODEL_SETTINGS.collisionIterations),
    pathTimeMargin: String(pathTimeMargin),
  }
}

function parseNumberInput(value: string): number {
  if (value.trim() === '') return Number.NaN
  return Number(value)
}

export function parseModelSettingsDraft(
  draft: ModelSettingsDraft,
): SimulationSettingsInput {
  return {
    seed: parseNumberInput(draft.seed),
    stepFrequencyHz: parseNumberInput(draft.stepFrequencyHz),
    cellSizeM: parseNumberInput(draft.cellSizeM),
    neighborRadiusM: parseNumberInput(draft.neighborRadiusM),
    neighborAngleDeg: parseNumberInput(draft.neighborAngleDeg),
    followWeight: parseNumberInput(draft.followWeight),
    separationWeight: parseNumberInput(draft.separationWeight),
    overlapToleranceM: parseNumberInput(draft.overlapToleranceM),
    collisionIterations: parseNumberInput(draft.collisionIterations),
    pathTimeMargin: parseNumberInput(draft.pathTimeMargin),
  }
}

export function formatSpeedLabel(speed: number): string {
  return `${String(speed).replace('.', ',')}×`
}
