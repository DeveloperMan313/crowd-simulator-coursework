export type DiagnosticSeverity = 'error' | 'warning'

export type DiagnosticCode =
  | 'MISSING_MAP'
  | 'MISSING_GROUP'
  | 'MISSING_START_POINT'
  | 'MISSING_DESTINATION_POINT'
  | 'GROUP_BINDING_NOT_FOUND'
  | 'GROUP_COUNT_EXCEEDS_MEMBERS'
  | 'DUPLICATE_AGENT_ID'
  | 'INTERVAL_CONFLICT'
  | 'INVALID_BOUNDS'
  | 'INVALID_OBSTACLE'
  | 'INVALID_POINT'
  | 'POINT_OUTSIDE_BOUNDS'
  | 'POINT_ON_BOUNDARY'
  | 'POINT_ON_WALL'
  | 'POINT_IN_OBSTACLE'
  | 'PERIOD_INVALID'
  | 'FILTER_EVALUATION_ERROR'
  | 'PERIOD_TOO_LONG'

export interface Diagnostic {
  code: DiagnosticCode
  severity: DiagnosticSeverity
  message: string
  entityKind?: 'map' | 'group' | 'schedule' | 'analytics'
  entityId?: string
  field?: string
  referenceId?: string
  details?: Record<string, unknown>
}

export function hasBlockingDiagnostics(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === 'error')
}

export function isReadyForSimulation(diagnostics: readonly Diagnostic[]): boolean {
  return !hasBlockingDiagnostics(diagnostics)
}

export function getMissingGroupIds(diagnostics: readonly Diagnostic[]): string[] {
  return [
    ...new Set(
      diagnostics
        .filter((diagnostic) => diagnostic.code === 'MISSING_GROUP' && diagnostic.referenceId)
        .map((diagnostic) => diagnostic.referenceId!),
    ),
  ]
}
