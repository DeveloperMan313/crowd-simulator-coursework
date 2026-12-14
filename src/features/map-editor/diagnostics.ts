import { MapSchema, type MapEntity } from '@/models/map'
import { formatZodIssues } from '@/models/documents'
import { validateMapContext } from '@/models/validation'
import { validateMapGeometry } from '@/engine/geometry'
import type { MapEditorDiagnostic, MapValidationReport } from './types'

/**
 * Собирает диагностику карты из существующих проверок моделей и геометрии.
 * Пересечения, вложенность и самопересечения контуров не считаются ошибками:
 * они не добавляют диагностик сами по себе.
 */
export function validateMapForEditing(map: MapEntity): MapValidationReport {
  const parsed = MapSchema.safeParse(map)
  const formatIssues = parsed.success ? [] : formatZodIssues(parsed.error)
  const geometry = validateMapGeometry(map)
  const contextDiagnostics = validateMapContext(map)
  const diagnostics: MapEditorDiagnostic[] = []
  const seen = new Set<string>()

  const push = (diagnostic: MapEditorDiagnostic): void => {
    const key = [
      diagnostic.code,
      diagnostic.field ?? '',
      diagnostic.pointId ?? '',
      diagnostic.obstacleId ?? '',
      diagnostic.message,
    ].join('|')
    if (seen.has(key)) return
    seen.add(key)
    diagnostics.push(diagnostic)
  }

  for (const issue of formatIssues) {
    push({
      severity: 'error',
      code: 'INVALID_FORMAT',
      message: issue.message,
      field: issue.path,
      source: 'schema',
    })
  }

  for (const issue of geometry.issues) {
    push({
      severity: 'error',
      code: issue.code,
      message: issue.message,
      field: issue.field,
      ...(issue.obstacleId ? { obstacleId: issue.obstacleId } : {}),
      ...(issue.pointId ? { pointId: issue.pointId } : {}),
      source: 'geometry',
    })
  }

  for (const diagnostic of contextDiagnostics) {
    push({
      severity: diagnostic.severity,
      code: diagnostic.code,
      message: diagnostic.message,
      ...(diagnostic.field ? { field: diagnostic.field } : {}),
      ...(diagnostic.code === 'POINT_OUTSIDE_BOUNDS' && diagnostic.referenceId
        ? { pointId: diagnostic.referenceId }
        : {}),
      source: 'context',
    })
  }

  return {
    valid:
      formatIssues.length === 0 &&
      geometry.valid &&
      contextDiagnostics.every((item) => item.severity !== 'error'),
    formatIssues,
    geometry,
    diagnostics,
  }
}
