import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useFlowFieldView, type FlowFieldView } from '@/engine/flow-field-view'
import type { MapEntity } from '@/models/map'
import { createFlowFieldLayer, type FlowFieldLayer } from '@/renderer/flow-field'
import type { MapCanvasProps } from '@/renderer/map-canvas'

interface EnabledField {
  mapId: string
  pointId: string
  field: FlowFieldView
}

export function useMapFlowField(map: MapEntity | null, pointId: string | null) {
  const field = useFlowFieldView(map, pointId)
  const [enabledFor, setEnabledFor] = useState<EnabledField | null>(null)
  const layerRef = useRef<FlowFieldLayer | null>(null)
  const shownFieldRef = useRef<FlowFieldView | null>(null)
  const checked =
    enabledFor !== null &&
    enabledFor.mapId === map?.id &&
    enabledFor.pointId === pointId &&
    enabledFor.field === field

  // Не включаем слой автоматически после возврата к точке или отмены правок.
  if (enabledFor && !checked) setEnabledFor(null)

  const shownField = checked ? field : null
  useLayoutEffect(() => {
    shownFieldRef.current = shownField
    layerRef.current?.setField(shownField)
  }, [shownField])

  const createLayer = useCallback<NonNullable<MapCanvasProps['createLayer']>>((context) => {
    const layer = createFlowFieldLayer(context)
    layer.setField(shownFieldRef.current)
    layerRef.current = layer
    return {
      view: layer.view,
      render: (frame) => layer.render(frame),
      destroy: () => {
        layerRef.current = null
        layer.destroy()
      },
    }
  }, [])

  return {
    checked,
    unavailableReason: field
      ? null
      : 'Нет актуального поля. Сохраните карту и запустите симуляцию, где эта точка — цель расписания. Выберите её в симуляции.',
    setChecked: (next: boolean) => {
      setEnabledFor(
        next && map && pointId !== null && field
          ? { mapId: map.id, pointId, field }
          : null,
      )
    },
    createLayer,
  }
}
