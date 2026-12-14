import type { Diagnostic } from '@/models/diagnostics'
import { getMissingGroupIds, isReadyForSimulation } from '@/models/diagnostics'
import { GroupSchema, type GroupEntity } from '@/models/group'
import { MapSchema, type MapEntity } from '@/models/map'
import {
  DEFAULT_PATH_TIME_MARGIN,
  ExperimentPeriodSchema,
  ScheduleSchema,
  type ExperimentPeriod,
  type ScheduleEntity,
} from '@/models/schedule'
import { ModelSettingsSchema, type ModelSettings } from '@/models/settings'
import { validateExperimentContext } from '@/models/validation'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type {
  AppliedSimulationSettings,
  SimulationLaunchInput,
  SimulationLaunchIssue,
  SimulationLaunchResult,
  SimulationLaunchSnapshot,
  SimulationLaunchValidation,
} from './types'
import { parseSimulationZones } from './zones'

function cloneData<T>(value: T): T {
  return structuredClone(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function findFrozenValue<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      findFrozenValue((value as Record<string, unknown>)[key])
    }
    Object.freeze(value)
  }
  return value
}

function zodIssues(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  code: string,
  prefix: string,
): SimulationLaunchIssue[] {
  return issues.map((issue) => {
    const path = issue.path.map(String).join('.')
    const field = [prefix, path].filter((part) => part.length > 0).join('.')
    return {
      code,
      message: issue.message,
      ...(field.length > 0 ? { field } : {}),
    }
  })
}

interface AnalyzedLaunch {
  readonly validation: SimulationLaunchValidation
  readonly snapshot: SimulationLaunchSnapshot | null
}

function validationFrom(
  diagnostics: Diagnostic[],
  issues: SimulationLaunchIssue[],
): SimulationLaunchValidation {
  const frozenDiagnostics = diagnostics.map((diagnostic) => ({
    ...diagnostic,
  }))
  const frozenIssues = issues.map((issue) => ({ ...issue }))
  return {
    ready:
      isReadyForSimulation(frozenDiagnostics) && frozenIssues.length === 0,
    diagnostics: frozenDiagnostics,
    issues: frozenIssues,
    missingGroupIds: getMissingGroupIds(frozenDiagnostics),
  }
}

function parseLaunch(input: SimulationLaunchInput): {
  map: MapEntity | null
  groups: GroupEntity[] | null
  schedule: ScheduleEntity | null
  period: ExperimentPeriod | null
  settings: ModelSettings | null
  appliedSettings: AppliedSimulationSettings | null
  zones: ZoneAnalyticsConfig[] | null
  recordingIntervalSeconds: number | undefined
  issueList: SimulationLaunchIssue[]
} {
  const issueList: SimulationLaunchIssue[] = []

  const mapResult = MapSchema.safeParse(cloneData(input.map))
  if (!mapResult.success) {
    issueList.push(...zodIssues(mapResult.error.issues, 'INVALID_DATA', 'map'))
  }
  const map = mapResult.success ? mapResult.data : null

  let groups: GroupEntity[] | null = []
  if (!Array.isArray(input.groups)) {
    issueList.push({
      code: 'INVALID_DATA',
      message: 'Список групп должен быть массивом',
      field: 'groups',
    })
    groups = null
  } else {
    const parsedGroups: GroupEntity[] = []
    input.groups.forEach((group, index) => {
      const result = GroupSchema.safeParse(cloneData(group))
      if (!result.success) {
        issueList.push(
          ...zodIssues(result.error.issues, 'INVALID_DATA', `groups.${index}`),
        )
      } else {
        parsedGroups.push(result.data)
      }
    })
    if (issueList.length > 0) groups = null
    else groups = parsedGroups
  }

  const scheduleResult = ScheduleSchema.safeParse(cloneData(input.schedule))
  if (!scheduleResult.success) {
    issueList.push(
      ...zodIssues(scheduleResult.error.issues, 'INVALID_DATA', 'schedule'),
    )
  }
  const schedule = scheduleResult.success ? scheduleResult.data : null

  let period: ExperimentPeriod | null = null
  if (input.period !== undefined) {
    const periodResult = ExperimentPeriodSchema.safeParse(cloneData(input.period))
    if (!periodResult.success) {
      issueList.push(
        ...zodIssues(periodResult.error.issues, 'INVALID_DATA', 'period'),
      )
    } else {
      period = periodResult.data
    }
  } else if (schedule) {
    period = schedule.experiment
  }

  let zones: ZoneAnalyticsConfig[] | null = null
  const zonesResult = parseSimulationZones(input.zones)
  if (!zonesResult.ok) {
    issueList.push(
      ...zonesResult.issues.map((issue) => ({
        code: 'INVALID_DATA',
        message: issue.message,
        ...(issue.field !== undefined ? { field: issue.field } : {}),
      })),
    )
  } else {
    zones = [...zonesResult.zones]
  }

  let recordingIntervalSeconds: number | undefined
  if (input.recordingIntervalSeconds !== undefined) {
    const value = input.recordingIntervalSeconds
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value <= 0
    ) {
      issueList.push({
        code: 'INVALID_SETTINGS',
        message:
          'Интервал записи должен быть положительным конечным числом секунд',
        field: 'recordingIntervalSeconds',
      })
    } else {
      recordingIntervalSeconds = value
    }
  }

  let settings: ModelSettings | null = null
  let appliedSettings: AppliedSimulationSettings | null = null
  const rawSettings: unknown =
    input.settings === undefined ? {} : cloneData(input.settings)
  const hasMarginOverride =
    isRecord(rawSettings) && rawSettings.pathTimeMargin !== undefined
  const settingsResult = ModelSettingsSchema.safeParse(rawSettings)
  if (!settingsResult.success) {
    issueList.push(
      ...zodIssues(
        settingsResult.error.issues,
        'INVALID_SETTINGS',
        'settings',
      ),
    )
  } else {
    settings = settingsResult.data
    if (schedule && period) {
      const effectiveMargin = hasMarginOverride
        ? settings.pathTimeMargin
        : (schedule.settings?.pathTimeMargin ?? DEFAULT_PATH_TIME_MARGIN)
      appliedSettings = Object.freeze({
        seed: settings.seed,
        stepFrequencyHz: settings.stepFrequencyHz,
        stepSeconds: 1 / settings.stepFrequencyHz,
        cellSizeM: settings.cellSizeM,
        neighborRadiusM: settings.neighborRadiusM,
        neighborAngleDeg: settings.neighborAngleDeg,
        followWeight: settings.followWeight,
        separationWeight: settings.separationWeight,
        overlapToleranceM: settings.overlapToleranceM,
        collisionIterations: settings.collisionIterations,
        pathTimeMargin: effectiveMargin,
        roomCapacity: settings.roomCapacity,
        roomThroughput: settings.roomThroughput,
      })
    }
  }

  return {
    map,
    groups,
    schedule,
    period,
    settings,
    appliedSettings,
    zones,
    recordingIntervalSeconds,
    issueList,
  }
}

function analyzeLaunch(input: SimulationLaunchInput): AnalyzedLaunch {
  const parsed = parseLaunch(input)
  const issues = parsed.issueList
  const diagnostics: Diagnostic[] = []

  if (parsed.map && parsed.groups && parsed.schedule && parsed.period) {
    if (parsed.schedule.groupBindings.length === 0) {
      issues.push({
        code: 'NO_ACTIVE_AGENTS',
        message: 'В расписании нет привязок групп с активными участниками',
        field: 'schedule.groupBindings',
      })
    } else {
      const context = validateExperimentContext({
        map: parsed.map,
        schedule: parsed.schedule,
        groups: parsed.groups,
        period: parsed.period,
      })
      diagnostics.push(...context.diagnostics)
    }
  }

  const validation = validationFrom(diagnostics, issues)
  if (
    !validation.ready ||
    !parsed.map ||
    !parsed.groups ||
    !parsed.schedule ||
    !parsed.period ||
    !parsed.appliedSettings ||
    !parsed.zones
  ) {
    return { validation, snapshot: null }
  }

  const frozenPeriod = findFrozenValue(cloneData(parsed.period))
  const frozenApplied = findFrozenValue({ ...parsed.appliedSettings })
  const snapshot: SimulationLaunchSnapshot = findFrozenValue({
    map: parsed.map,
    groups: parsed.groups,
    schedule: parsed.schedule,
    period: frozenPeriod,
    appliedSettings: frozenApplied,
    renderEnabled: input.renderEnabled !== false,
    ...(parsed.zones.length > 0 ? { zones: parsed.zones } : {}),
    ...(parsed.recordingIntervalSeconds !== undefined
      ? { recordingIntervalSeconds: parsed.recordingIntervalSeconds }
      : {}),
  })
  return { validation, snapshot }
}

/** Проверяет запуск и возвращает диагностику без изменения исходных данных. */
export function validateSimulationLaunch(
  input: SimulationLaunchInput,
): SimulationLaunchValidation {
  const analyzed = analyzeLaunch(input)
  return freezeValidation(analyzed.validation)
}

function freezeValidation(
  validation: SimulationLaunchValidation,
): SimulationLaunchValidation {
  for (const diagnostic of validation.diagnostics) {
    if (diagnostic.details) {
      findFrozenValue(diagnostic.details)
    }
    Object.freeze(diagnostic)
  }
  for (const issue of validation.issues) Object.freeze(issue)
  Object.freeze(validation.diagnostics)
  Object.freeze(validation.issues)
  Object.freeze(validation.missingGroupIds)
  return Object.freeze(validation)
}

/**
 * Создаёт проверенный и глубоко замороженный снимок запуска.
 * При ошибках возвращает диагностику и не создаёт снимок.
 */
export function createSimulationLaunchSnapshot(
  input: SimulationLaunchInput,
): SimulationLaunchResult {
  const analyzed = analyzeLaunch(input)
  if (!analyzed.snapshot) {
    return { ok: false, validation: freezeValidation(analyzed.validation) }
  }
  return {
    ok: true,
    snapshot: analyzed.snapshot,
  }
}
