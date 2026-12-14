import { useCallback, useSyncExternalStore } from 'react'
import type { MapEntity } from '@/models/map'
import type { FlowFieldView } from './types'
import { getFlowFieldView, subscribeFlowFields } from './store'

const getServerSnapshot = (): FlowFieldView | null => null

/**
 * Подписка React на кэш полей. Возвращает стабильный объект FlowFieldView
 * для выбранного поля и перерисовывается при публикации или очистке кэша.
 */
export function useFlowFieldView(
  map: MapEntity | null | undefined,
  pointId: string | null,
): FlowFieldView | null {
  const getSnapshot = useCallback((): FlowFieldView | null => {
    if (!map || pointId === null) return null
    return getFlowFieldView(map, pointId)
  }, [map, pointId])
  return useSyncExternalStore(
    subscribeFlowFields,
    getSnapshot,
    getServerSnapshot,
  )
}
