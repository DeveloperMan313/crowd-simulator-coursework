import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createSimulationLaunchSnapshot } from '@/engine/core/launch'
import { SimulationRun } from '@/engine/core/simulation-run'
import { makeSmallLaunchInput } from '@/engine/core/test-scene'
import type { MapEntity } from '@/models/map'
import { useFlowFieldView } from './hook'
import {
  clearFlowFieldViews,
  getFlowFieldView,
  sharedFlowFieldViewCache,
  subscribeFlowFields,
} from './store'

function Probe({
  map,
  pointId,
}: {
  readonly map: MapEntity | null
  readonly pointId: string | null
}) {
  const view = useFlowFieldView(map, pointId)
  return (
    <div data-testid="view">
      {view
        ? `${view.pointId}:${view.originX}:${view.originY}:${view.directions.byteLength}`
        : 'none'}
    </div>
  )
}

afterEach(() => {
  clearFlowFieldViews()
})

describe('useFlowFieldView', () => {
  it('подписывается на публикацию, обновляется при изменении кэша и очистке', () => {
    const result = createSimulationLaunchSnapshot(
      makeSmallLaunchInput({
        period: {
          start: '2026-05-01T09:00',
          end: '2026-05-01T09:01',
        },
        renderEnabled: false,
      }),
    )
    if (!result.ok) throw new Error('Запуск отклонён')
    const run = new SimulationRun(result.snapshot)
    for (const _ of run.prepare()) {
      // Подготовка полей.
    }
    const map = result.snapshot.map
    const snapshot = run.createFlowFieldViewSnapshot('run-1')
    const notifications: number[] = []
    const unsubscribe = subscribeFlowFields(() => {
      notifications.push(1)
    })

    render(<Probe map={map} pointId="room-a" />)
    expect(screen.getByTestId('view')).toHaveTextContent('none')

    act(() => {
      sharedFlowFieldViewCache.storeSnapshot(snapshot)
    })
    expect(screen.getByTestId('view')).toHaveTextContent(
      `room-a:0:0:${snapshot.grid.cellCount}`,
    )
    const first = getFlowFieldView(map, 'room-a')
    expect(first).toBe(getFlowFieldView(map, 'room-a'))
    expect(notifications.length).toBeGreaterThan(0)

    act(() => {
      clearFlowFieldViews()
    })
    expect(screen.getByTestId('view')).toHaveTextContent('none')
    unsubscribe()
  })
})
