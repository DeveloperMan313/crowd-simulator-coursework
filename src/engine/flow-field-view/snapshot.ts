import { computeFlowFieldMapFingerprint } from './fingerprint'
import { isUint8ArrayValue } from './typed-array'
import {
  DEFAULT_FLOW_FIELD_VIEW_BUDGET_BYTES,
  FLOW_FIELD_VIEW_VERSION,
  type BuildFlowFieldViewSnapshotInput,
  type FlowFieldViewField,
  type FlowFieldViewFieldMetadata,
  type FlowFieldViewGrid,
  type FlowFieldViewSnapshot,
} from './types'

function cloneGrid(grid: FlowFieldViewGrid): FlowFieldViewGrid {
  return {
    bounds: {
      x: grid.bounds.x,
      y: grid.bounds.y,
      width: grid.bounds.width,
      height: grid.bounds.height,
    },
    cellSizeM: grid.cellSizeM,
    columns: grid.columns,
    rows: grid.rows,
    cellCount: grid.cellCount,
    radiusM: grid.radiusM,
  }
}

function cloneMetadata(
  metadata: FlowFieldViewFieldMetadata,
): FlowFieldViewFieldMetadata {
  return {
    goalPointId: metadata.goalPointId,
    goalPosition: {
      x: metadata.goalPosition.x,
      y: metadata.goalPosition.y,
    },
    status: metadata.status,
    unreachableReason: metadata.unreachableReason,
    anchorCellIndex: metadata.anchorCellIndex,
    approachPoint: metadata.approachPoint
      ? {
          x: metadata.approachPoint.x,
          y: metadata.approachPoint.y,
        }
      : null,
    approachDistanceM: metadata.approachDistanceM,
    reachableCellCount: metadata.reachableCellCount,
    directionsBytes: metadata.directionsBytes,
  }
}

function normalizeBudget(value: number | undefined): number {
  if (value === undefined) return DEFAULT_FLOW_FIELD_VIEW_BUDGET_BYTES
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError('Бюджет памяти снимка полей должен быть неотрицательным конечным числом')
  }
  return Math.floor(value)
}

/**
 * Собирает снимок рассчитанных полей: копирует направления только в пределах
 * бюджета, оставляя остальные поля доступными для точечного запроса.
 */
export function buildFlowFieldViewSnapshot(
  input: BuildFlowFieldViewSnapshotInput,
): FlowFieldViewSnapshot {
  const budgetBytes = normalizeBudget(input.budgetBytes)
  const grid = cloneGrid(input.grid)
  const fields: FlowFieldViewField[] = []
  let includedBytes = 0
  let totalDirectionsBytes = 0

  for (const source of input.fields) {
    const metadata = cloneMetadata(source.metadata)
    if (metadata.status !== 'ready' || metadata.directionsBytes <= 0) {
      if (metadata.status === 'ready') {
        totalDirectionsBytes += Math.max(0, metadata.directionsBytes)
      }
      fields.push({
        ...metadata,
        directionsStatus:
          metadata.status === 'unreachable' ? 'unreachable' : 'deferred',
        directions: null,
      })
      continue
    }
    totalDirectionsBytes += metadata.directionsBytes
    if (includedBytes + metadata.directionsBytes <= budgetBytes) {
      const copy = source.copyDirections()
      if (
        isUint8ArrayValue(copy) &&
        copy.byteLength === metadata.directionsBytes
      ) {
        includedBytes += copy.byteLength
        fields.push({
          ...metadata,
          directionsStatus: 'included',
          directions: copy,
        })
        continue
      }
    }
    fields.push({
      ...metadata,
      directionsStatus: 'deferred',
      directions: null,
    })
  }

  const complete = fields.every(
    (field) =>
      field.status !== 'ready' || field.directionsStatus === 'included',
  )
  return {
    version: input.version ?? FLOW_FIELD_VIEW_VERSION,
    runId: input.runId,
    mapId: input.map.id,
    mapFingerprint:
      input.mapFingerprint ?? computeFlowFieldMapFingerprint(input.map),
    grid,
    fields,
    includedBytes,
    totalDirectionsBytes,
    budgetBytes,
    complete,
  }
}
