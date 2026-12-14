import { act, renderHook } from '@testing-library/react'
import { Application } from 'pixi.js'
import { afterEach, describe, expect, it } from 'vitest'
import { buildFlowFieldViewSnapshot, sharedFlowFieldViewCache } from '@/engine/flow-field-view'
import type { MapEntity } from '@/models/map'
import { CameraController } from '@/renderer/camera-controller'
import { readDocumentCanvasPalette } from '@/renderer/tokens'
import { makeMap, ROOM_POINT_ID, START_POINT_ID } from '@/test/fixtures'
import { useMapFlowField } from './use-map-flow-field'

function publishFields(map: MapEntity): void {
  const snapshot = buildFlowFieldViewSnapshot({
    runId: 'maps-flow-test',
    map,
    grid: {
      bounds: map.bounds, columns: 10, rows: 10, cellCount: 100, cellSizeM: 10, radiusM: 0.25,
    },
    fields: map.points.map((point) => ({
      metadata: {
        goalPointId: point.id,
        goalPosition: point.position,
        status: 'ready',
        unreachableReason: null,
        anchorCellIndex: 5,
        approachPoint: point.position,
        approachDistanceM: 0,
        reachableCellCount: 2,
        directionsBytes: 100,
      },
      copyDirections: () => Uint8Array.from({ length: 100 }, (_, index) =>
        index === 4 ? 1 : index === 5 ? 9 : 0,
      ),
    })),
  })
  expect(sharedFlowFieldViewCache.storeSnapshot(snapshot)).toBe(true)
}

function setup() {
  const map = makeMap()
  const props: { map: MapEntity | null; pointId: string | null } = {
    map,
    pointId: ROOM_POINT_ID,
  }
  const hook = renderHook(({ map, pointId }) => useMapFlowField(map, pointId), {
    initialProps: props,
  })
  const controller = new CameraController()
  controller.setViewport(600, 400, 1)
  controller.setContentBounds(map.bounds)
  const layer = hook.result.current.createLayer({ app: new Application(), controller })!
  const palette = readDocumentCanvasPalette(() => ({ r: 0, g: 0, b: 0, a: 1 }))
  const renderLayer = (currentMap: MapEntity) => {
    layer.render({
      camera: controller.camera,
      viewport: controller.viewport,
      palette,
      map: currentMap,
      deltaSeconds: 0,
    })
    return layer.view.visible
  }
  return { ...hook, layer, map, renderLayer }
}

afterEach(() => {
  sharedFlowFieldViewCache.clear()
})

describe('слой поля потоков редактора', () => {
  it('реагирует на публикацию и очистку кэша, а также на галочку без изменения камеры', () => {
    const { result, layer, map, renderLayer } = setup()
    try {
      expect(result.current.unavailableReason).toMatch(/запустите симуляцию/)
      expect(renderLayer(map)).toBe(false)

      act(() => publishFields(map))
      expect(result.current.unavailableReason).toBeNull()
      expect(result.current.checked).toBe(false)
      act(() => result.current.setChecked(true))
      expect(result.current.checked).toBe(true)
      expect(renderLayer(map)).toBe(true)

      act(() => result.current.setChecked(false))
      expect(renderLayer(map)).toBe(false)
      act(() => result.current.setChecked(true))
      expect(renderLayer(map)).toBe(true)
      act(() => sharedFlowFieldViewCache.clear())
      expect(result.current.checked).toBe(false)
      expect(result.current.unavailableReason).not.toBeNull()
      expect(renderLayer(map)).toBe(false)
    } finally {
      layer.destroy?.()
    }
  })

  it.each([
    ['смене точки', (map: MapEntity) => ({ map, pointId: START_POINT_ID }), true],
    ['смене карты', (map: MapEntity) => ({ map: { ...map, id: 'other-map' } }), false],
    ['перемещении точки', (map: MapEntity) => ({
      map: {
        ...map,
        points: map.points.map((point) =>
          point.id === ROOM_POINT_ID ? { ...point, position: { x: 21, y: 20 } } : point,
        ),
      },
    }), false],
    ['перемещении препятствия', (map: MapEntity) => ({
      map: {
        ...map,
        obstacles: map.obstacles.map((obstacle) => ({
          ...obstacle,
          vertices: obstacle.vertices.map(({ x, y }) => ({ x: x + 1, y })),
        })),
      },
    }), false],
  ] as const)('очищает слой при %s и не включает его после возврата', (_, change, available) => {
    const { result, rerender, layer, map, renderLayer } = setup()
    try {
      act(() => publishFields(map))
      act(() => result.current.setChecked(true))
      expect(renderLayer(map)).toBe(true)

      const next = { pointId: ROOM_POINT_ID, ...change(map) }
      rerender(next)
      expect(result.current.checked).toBe(false)
      expect(result.current.unavailableReason === null).toBe(available)
      expect(renderLayer(next.map)).toBe(false)

      rerender({ map, pointId: ROOM_POINT_ID })
      expect(result.current.unavailableReason).toBeNull()
      expect(result.current.checked).toBe(false)
      expect(renderLayer(map)).toBe(false)
    } finally {
      layer.destroy?.()
    }
  })
})
