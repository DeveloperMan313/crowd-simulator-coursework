import { describe, expect, it, vi } from 'vitest'
import type { MapEntity } from '@/models/map'
import { createSimulationLaunchSnapshot } from '@/engine/core/launch'
import { SimulationRun } from '@/engine/core/simulation-run'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import { computeFlowFieldMapFingerprint } from './fingerprint'
import { buildFlowFieldViewSnapshot } from './snapshot'
import { FlowFieldViewCache } from './store'

const PERIOD = {
  start: '2026-05-01T09:00',
  end: '2026-05-01T09:01',
}

function prepareRun(
  input = makeSmallLaunchInput({
    period: PERIOD,
    renderEnabled: false,
    settings: { stepFrequencyHz: 10, seed: 7 },
  }),
): { run: SimulationRun; map: MapEntity } {
  const result = createSimulationLaunchSnapshot(input)
  if (!result.ok) throw new Error('Запуск отклонён')
  const run = new SimulationRun(result.snapshot)
  for (const _ of run.prepare()) {
    // Подготовка навигации и полей.
  }
  return { run, map: result.snapshot.map }
}

describe('снимок полей направлений', () => {
  it('копирует фактические поля с верхним левым origin и не повреждает движок', () => {
    const base = makeSmallLaunchInput({
      period: PERIOD,
      renderEnabled: false,
      settings: { stepFrequencyHz: 10, seed: 7 },
    })
    const shiftedMap: MapEntity = {
      ...base.map,
      bounds: { x: 5, y: 7, width: 12, height: 8 },
      points: base.map.points.map((point) => ({
        ...point,
        position: {
          x: point.position.x + 5,
          y: point.position.y + 7,
        },
      })),
    }
    const { run, map } = prepareRun({ ...base, map: shiftedMap })
    const snapshot = run.createFlowFieldViewSnapshot('run-1')
    const cellCount = snapshot.grid.columns * snapshot.grid.rows
    expect(snapshot.version).toBe(1)
    expect(snapshot.runId).toBe('run-1')
    expect(snapshot.mapId).toBe(map.id)
    expect(snapshot.mapFingerprint).toBe(computeFlowFieldMapFingerprint(map))
    expect(snapshot.grid).toMatchObject({
      bounds: { x: 5, y: 7, width: 12, height: 8 },
      cellSizeM: 0.2,
      radiusM: 0.25,
    })
    expect(snapshot.grid.bounds.x).toBe(5)
    expect(snapshot.grid.bounds.y).toBe(7)
    expect(snapshot.fields.map((field) => field.goalPointId)).toEqual([
      'room-a',
      'room-b',
    ])
    expect(
      snapshot.fields.every(
        (field) =>
          field.status === 'ready' &&
          field.directionsStatus === 'included' &&
          field.directions?.byteLength === cellCount,
      ),
    ).toBe(true)
    expect(snapshot.complete).toBe(true)
    expect(snapshot.includedBytes).toBe(cellCount * 2)
    expect(snapshot.totalDirectionsBytes).toBe(cellCount * 2)

    const cache = new FlowFieldViewCache()
    expect(cache.storeSnapshot(snapshot)).toBe(true)
    const view = cache.getFlowFieldView(map, 'room-a')
    expect(view).not.toBeNull()
    expect(view).toBe(cache.getFlowFieldView(map, 'room-a'))
    expect(view).toMatchObject({
      pointId: 'room-a',
      originX: 5,
      originY: 7,
      columns: snapshot.grid.columns,
      rows: snapshot.grid.rows,
      cellSizeM: 0.2,
    })
    expect(view?.directions).toBeInstanceOf(Uint8Array)
    expect(view?.directions.byteLength).toBe(cellCount)
    // Поле строится только для фактически рассчитанных целей.
    expect(cache.getFlowFieldView(map, 'start')).toBeNull()

    // Второй снимок и шаг расчёта не зависят от изменения первого снимка.
    const copy = snapshot.fields[0]!.directions!
    const firstByte = copy[0]
    copy[0] = (copy[0] ?? 0) ^ 0xff
    const fresh = run.createFlowFieldViewSnapshot('run-1')
    expect(fresh.fields[0]!.directions![0]).toBe(firstByte)
    expect(fresh.fields[0]!.directions!.buffer).not.toBe(copy.buffer)
    expect(() => run.step()).not.toThrow()
  })

  it('ограничивает первичный снимок бюджетом и позволяет запросить поле отдельно', () => {
    const { run, map } = prepareRun()
    const probe = run.createFlowFieldViewSnapshot('run-1')
    const cellCount = probe.grid.columns * probe.grid.rows
    const limited = run.createFlowFieldViewSnapshot('run-1', cellCount)
    expect(limited.budgetBytes).toBe(cellCount)
    expect(limited.complete).toBe(false)
    expect(limited.includedBytes).toBeLessThanOrEqual(cellCount)
    expect(limited.totalDirectionsBytes).toBe(cellCount * 2)
    expect(limited.fields[0]).toMatchObject({
      goalPointId: 'room-a',
      directionsStatus: 'included',
    })
    expect(limited.fields[1]).toMatchObject({
      goalPointId: 'room-b',
      directionsStatus: 'deferred',
      directions: null,
    })

    const first = run.getFlowFieldViewField('room-a')
    expect(first?.directionsStatus).toBe('included')
    expect(first?.directions?.byteLength).toBe(cellCount)
    const second = run.getFlowFieldViewField('room-b')
    expect(second?.directionsStatus).toBe('included')
    expect(second?.directions?.byteLength).toBe(cellCount)
    expect(second?.directions?.buffer).not.toBe(
      limited.fields[1]?.directions?.buffer,
    )
    expect(run.getFlowFieldViewField('start')).toBeNull()

    const cache = new FlowFieldViewCache()
    expect(cache.storeSnapshot(limited)).toBe(true)
    expect(cache.getFlowFieldView(map, 'room-a')).not.toBeNull()
    expect(cache.getFlowFieldView(map, 'room-b')).toBeNull()
    expect(cache.getFlowFieldViewField(map, 'room-b')?.directionsStatus).toBe(
      'deferred',
    )

    const listener = vi.fn()
    cache.subscribe(listener)
    expect(cache.updateFieldView('wrong-run', second!)).toBe(false)
    expect(cache.updateFieldView('run-1', second!)).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(cache.getFlowFieldView(map, 'room-b')).not.toBeNull()
    expect(cache.getFlowFieldViewField(map, 'room-a')).toBe(
      cache.getFlowFieldViewField(map, 'room-a'),
    )
    expect(cache.current?.complete).toBe(true)
  })

  it('отклоняет чужую карту, изменённую геометрию, параметры и очищает кэш', () => {
    const { run, map } = prepareRun()
    const snapshot = run.createFlowFieldViewSnapshot('run-1')
    const cache = new FlowFieldViewCache()
    cache.storeSnapshot(snapshot)
    expect(cache.getFlowFieldView(map, 'room-a')).not.toBeNull()
    expect(
      cache.getForMap(map, {
        cellSizeM: snapshot.grid.cellSizeM,
        radiusM: snapshot.grid.radiusM,
        runId: 'run-1',
      }),
    ).toBe(cache.current)
    expect(cache.getForMap(map, { cellSizeM: 0.1 })).toBeNull()
    expect(cache.getForMap(map, { radiusM: 0.5 })).toBeNull()
    expect(cache.getForMap(map, { runId: 'run-2' })).toBeNull()

    const moved = structuredClone(map)
    const movedPoint = moved.points.find((point) => point.id === 'room-a')!
    movedPoint.position.x += 1
    expect(cache.getFlowFieldView(moved, 'room-a')).toBeNull()
    expect(cache.getFlowFieldViewField(moved, 'room-a')).toBeNull()

    const movedGeometry = structuredClone(map)
    movedGeometry.obstacles.push({
      id: 'new-wall',
      name: '',
      closed: false,
      vertices: [
        { x: 2, y: 2 },
        { x: 3, y: 3 },
      ],
    })
    expect(cache.getFlowFieldView(movedGeometry, 'room-a')).toBeNull()

    const otherMap = { ...structuredClone(map), id: 'other-map' }
    expect(cache.getFlowFieldView(otherMap, 'room-a')).toBeNull()

    // Мутация точки в уже проверенном объекте карты также исключает наложение.
    const mutable = structuredClone(map)
    expect(cache.getFlowFieldView(mutable, 'room-a')).not.toBeNull()
    mutable.points.find((point) => point.id === 'room-a')!.position.y += 1
    expect(cache.getFlowFieldView(mutable, 'room-a')).toBeNull()

    const listener = vi.fn()
    cache.subscribe(listener)
    cache.clear()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(cache.getFlowFieldView(map, 'room-a')).toBeNull()
    expect(cache.current).toBeNull()
  })

  it('не принимает повреждённый снимок', () => {
    const { run, map } = prepareRun()
    const snapshot = run.createFlowFieldViewSnapshot('run-1')
    const cache = new FlowFieldViewCache()
    expect(
      cache.storeSnapshot({
        ...snapshot,
        fields: [
          {
            ...snapshot.fields[0]!,
            directions: new Uint8Array(snapshot.grid.cellCount - 1),
          },
        ],
      }),
    ).toBe(false)
    expect(cache.getFlowFieldView(map, 'room-a')).toBeNull()
    expect(
      cache.storeSnapshot({
        ...snapshot,
        mapId: '',
      }),
    ).toBe(false)
  })

  it('строитель снимка не копирует направления сверх бюджета и учитывает недостижимые поля', () => {
    const { run, map } = prepareRun()
    const base = run.createFlowFieldViewSnapshot('run-1')
    const sourceFields = base.fields
    const built = buildFlowFieldViewSnapshot({
      runId: 'run-1',
      map,
      grid: base.grid,
      budgetBytes: 0,
      fields: sourceFields.map((field) => ({
        metadata: field,
        copyDirections: () => new Uint8Array(0),
      })),
    })
    expect(built.includedBytes).toBe(0)
    expect(built.complete).toBe(false)
    expect(
      built.fields.every((field) => field.directionsStatus === 'deferred'),
    ).toBe(true)
  })
})
