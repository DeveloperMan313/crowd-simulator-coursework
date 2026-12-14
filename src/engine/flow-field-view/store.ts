import type { MapEntity } from '@/models/map'
import { computeFlowFieldMapFingerprint } from './fingerprint'
import { isUint8ArrayValue } from './typed-array'
import {
  FLOW_FIELD_VIEW_VERSION,
  type FlowFieldView,
  type FlowFieldViewField,
  type FlowFieldViewSnapshot,
  type FlowFieldViewSnapshotLookupOptions,
} from './types'

interface StoredSnapshot {
  snapshot: FlowFieldViewSnapshot
  readonly fieldsById: Map<string, FlowFieldViewField>
  readonly views: Map<string, FlowFieldView>
}

interface ValidationCacheEntry {
  readonly stored: StoredSnapshot
  readonly fingerprint: string
}

function isFinitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0
}

function viewFromField(
  grid: FlowFieldViewSnapshot['grid'],
  field: FlowFieldViewField,
): FlowFieldView | null {
  if (
    field.status !== 'ready' ||
    field.directionsStatus !== 'included' ||
    !isUint8ArrayValue(field.directions) ||
    field.directions.byteLength !== grid.cellCount ||
    grid.columns * grid.rows !== grid.cellCount
  ) {
    return null
  }
  return Object.freeze({
    pointId: field.goalPointId,
    originX: grid.bounds.x,
    originY: grid.bounds.y,
    columns: grid.columns,
    rows: grid.rows,
    cellSizeM: grid.cellSizeM,
    directions: field.directions,
  })
}

function cloneField(field: FlowFieldViewField): FlowFieldViewField {
  return {
    goalPointId: field.goalPointId,
    goalPosition: { ...field.goalPosition },
    status: field.status,
    unreachableReason: field.unreachableReason,
    anchorCellIndex: field.anchorCellIndex,
    approachPoint: field.approachPoint ? { ...field.approachPoint } : null,
    approachDistanceM: field.approachDistanceM,
    reachableCellCount: field.reachableCellCount,
    directionsBytes: field.directionsBytes,
    directionsStatus: field.directionsStatus,
    directions: isUint8ArrayValue(field.directions)
      ? field.directions
      : null,
  }
}

function validateSnapshot(snapshot: FlowFieldViewSnapshot): boolean {
  if (
    !snapshot ||
    snapshot.version !== FLOW_FIELD_VIEW_VERSION ||
    typeof snapshot.runId !== 'string' ||
    snapshot.runId.length === 0 ||
    typeof snapshot.mapId !== 'string' ||
    snapshot.mapId.length === 0 ||
    typeof snapshot.mapFingerprint !== 'string' ||
    snapshot.mapFingerprint.length === 0
  ) {
    return false
  }
  const { grid } = snapshot
  if (
    !grid ||
    !Number.isFinite(grid.bounds.x) ||
    !Number.isFinite(grid.bounds.y) ||
    !isFinitePositive(grid.bounds.width) ||
    !isFinitePositive(grid.bounds.height) ||
    !isFinitePositive(grid.cellSizeM) ||
    !Number.isSafeInteger(grid.columns) ||
    grid.columns <= 0 ||
    !Number.isSafeInteger(grid.rows) ||
    grid.rows <= 0 ||
    grid.columns * grid.rows !== grid.cellCount ||
    !isFinitePositive(grid.radiusM)
  ) {
    return false
  }
  if (!Array.isArray(snapshot.fields)) return false
  const seen = new Set<string>()
  for (const field of snapshot.fields) {
    if (
      !field ||
      typeof field.goalPointId !== 'string' ||
      field.goalPointId.length === 0 ||
      seen.has(field.goalPointId)
    ) {
      return false
    }
    seen.add(field.goalPointId)
    if (
      field.directionsStatus === 'included' &&
      (!isUint8ArrayValue(field.directions) ||
        field.directions.byteLength !== grid.cellCount)
    ) {
      return false
    }
    if (
      field.directionsStatus !== 'included' &&
      field.directions !== null
    ) {
      return false
    }
    if (
      field.status === 'unreachable' &&
      field.directionsStatus === 'included'
    ) {
      return false
    }
  }
  return true
}

/**
 * Кэш последнего опубликованного снимка полей в памяти вкладки.
 * Хранит стабильные объекты FlowFieldView для одного поля и уведомляет
 * подписчиков при публикации, точечном обновлении поля и очистке.
 */
export class FlowFieldViewCache {
  private stored: StoredSnapshot | null = null
  private readonly listeners = new Set<() => void>()
  private readonly validationCache = new WeakMap<
    MapEntity,
    ValidationCacheEntry
  >()

  get current(): FlowFieldViewSnapshot | null {
    return this.stored?.snapshot ?? null
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  clear(): void {
    if (this.stored === null) return
    this.stored = null
    this.notify()
  }

  storeSnapshot(snapshot: FlowFieldViewSnapshot): boolean {
    if (!validateSnapshot(snapshot)) return false
    const fields = snapshot.fields.map(cloneField)
    const fieldsById = new Map<string, FlowFieldViewField>()
    const views = new Map<string, FlowFieldView>()
    for (const field of fields) {
      fieldsById.set(field.goalPointId, field)
      const view = viewFromField(snapshot.grid, field)
      if (view) views.set(field.goalPointId, view)
    }
    const normalized: FlowFieldViewSnapshot = {
      ...snapshot,
      grid: {
        ...snapshot.grid,
        bounds: { ...snapshot.grid.bounds },
      },
      fields,
    }
    this.stored = { snapshot: normalized, fieldsById, views }
    this.notify()
    return true
  }

  /**
   * Добавляет directions выбранного поля в текущий снимок (например, после
   * запроса поля, не вошедшего в бюджет). Другие поля и их объекты не меняются.
   */
  updateFieldView(runId: string, field: FlowFieldViewField): boolean {
    const stored = this.stored
    if (!stored || stored.snapshot.runId !== runId) return false
    const existing = stored.fieldsById.get(field.goalPointId)
    if (!existing) return false
    if (
      field.directionsStatus === 'included' &&
      (!isUint8ArrayValue(field.directions) ||
        field.directions.byteLength !== stored.snapshot.grid.cellCount)
    ) {
      return false
    }
    const nextField: FlowFieldViewField = {
      ...existing,
      status: field.status,
      unreachableReason: field.unreachableReason,
      anchorCellIndex: field.anchorCellIndex,
      approachPoint: field.approachPoint ? { ...field.approachPoint } : null,
      approachDistanceM: field.approachDistanceM,
      reachableCellCount: field.reachableCellCount,
      directionsBytes: field.directionsBytes,
      directionsStatus: field.directionsStatus,
      directions: field.directions,
    }
    stored.fieldsById.set(nextField.goalPointId, nextField)
    const view = viewFromField(stored.snapshot.grid, nextField)
    if (view) stored.views.set(nextField.goalPointId, view)
    else stored.views.delete(nextField.goalPointId)
    const fields = stored.snapshot.fields.map((item) =>
      item.goalPointId === nextField.goalPointId ? nextField : item,
    )
    let includedBytes = 0
    for (const item of fields) {
      if (item.directionsStatus === 'included' && item.directions) {
        includedBytes += item.directions.byteLength
      }
    }
    stored.snapshot = {
      ...stored.snapshot,
      fields,
      includedBytes,
      complete: fields.every(
        (item) =>
          item.status !== 'ready' || item.directionsStatus === 'included',
      ),
    }
    this.notify()
    return true
  }

  getForMap(
    map: MapEntity | null | undefined,
    options: FlowFieldViewSnapshotLookupOptions = {},
  ): FlowFieldViewSnapshot | null {
    const stored = this.validateMap(map)
    if (!stored) return null
    if (
      options.runId !== undefined &&
      options.runId !== stored.snapshot.runId
    ) {
      return null
    }
    if (
      options.cellSizeM !== undefined &&
      options.cellSizeM !== stored.snapshot.grid.cellSizeM
    ) {
      return null
    }
    if (
      options.radiusM !== undefined &&
      options.radiusM !== stored.snapshot.grid.radiusM
    ) {
      return null
    }
    return stored.snapshot
  }

  getFlowFieldViewField(
    map: MapEntity | null | undefined,
    pointId: string,
  ): FlowFieldViewField | null {
    if (!map || pointId.length === 0) return null
    const stored = this.validateMap(map)
    if (!stored) return null
    const field = stored.fieldsById.get(pointId)
    if (!field) return null
    const point = map.points.find((item) => item.id === pointId)
    if (
      !point ||
      point.position.x !== field.goalPosition.x ||
      point.position.y !== field.goalPosition.y
    ) {
      return null
    }
    return field
  }

  getFlowFieldView(
    map: MapEntity | null | undefined,
    pointId: string,
  ): FlowFieldView | null {
    if (!map || pointId.length === 0) return null
    const stored = this.validateMap(map)
    if (!stored) return null
    const field = stored.fieldsById.get(pointId)
    if (!field) return null
    const point = map.points.find((item) => item.id === pointId)
    if (
      !point ||
      point.position.x !== field.goalPosition.x ||
      point.position.y !== field.goalPosition.y
    ) {
      return null
    }
    return stored.views.get(pointId) ?? null
  }

  private validateMap(
    map: MapEntity | null | undefined,
  ): StoredSnapshot | null {
    if (!map || !this.stored) return null
    const stored = this.stored
    const cached = this.validationCache.get(map)
    if (cached && cached.stored === stored) {
      return cached.fingerprint === stored.snapshot.mapFingerprint &&
        map.id === stored.snapshot.mapId &&
        map.bounds.x === stored.snapshot.grid.bounds.x &&
        map.bounds.y === stored.snapshot.grid.bounds.y &&
        map.bounds.width === stored.snapshot.grid.bounds.width &&
        map.bounds.height === stored.snapshot.grid.bounds.height
        ? stored
        : null
    }
    const fingerprint = computeFlowFieldMapFingerprint(map)
    this.validationCache.set(map, { stored, fingerprint })
    if (
      map.id !== stored.snapshot.mapId ||
      fingerprint !== stored.snapshot.mapFingerprint
    ) {
      return null
    }
    return stored
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // Ошибка подписчика не должна ломать публикацию кэша.
      }
    }
  }
}

export const sharedFlowFieldViewCache = new FlowFieldViewCache()

export function getFlowFieldView(
  map: MapEntity | null | undefined,
  pointId: string,
): FlowFieldView | null {
  return sharedFlowFieldViewCache.getFlowFieldView(map, pointId)
}

export function getFlowFieldViewField(
  map: MapEntity | null | undefined,
  pointId: string,
): FlowFieldViewField | null {
  return sharedFlowFieldViewCache.getFlowFieldViewField(map, pointId)
}

export function getFlowFieldViewSnapshotForMap(
  map: MapEntity | null | undefined,
  options?: FlowFieldViewSnapshotLookupOptions,
): FlowFieldViewSnapshot | null {
  return sharedFlowFieldViewCache.getForMap(map, options)
}

export function subscribeFlowFields(listener: () => void): () => void {
  return sharedFlowFieldViewCache.subscribe(listener)
}

export function clearFlowFieldViews(): void {
  sharedFlowFieldViewCache.clear()
}
