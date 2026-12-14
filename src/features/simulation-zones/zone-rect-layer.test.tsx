import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ZoneAnalyticsConfig } from '@/engine/analytics'
import type { MapCanvasViewChange } from '@/renderer/map-canvas'
import { ZoneRectLayer } from './zone-rect-layer'

const zone: ZoneAnalyticsConfig = {
  id: 'zone-1',
  name: 'Входная зона',
  rect: { x: 0, y: 0, width: 10, height: 5 },
  observationWindow: {
    from: '2026-05-01T09:00',
    to: '2026-05-01T10:00',
  },
}

const view: MapCanvasViewChange = {
  camera: { center: { x: 5, y: 5 }, zoom: 10 },
  viewport: { cssWidth: 800, cssHeight: 600, dpr: 1 },
}

afterEach(() => {
  cleanup()
})

describe('слой прямоугольных зон поверх общего canvas', () => {
  it('переводит мировые координаты в экранные через публичную камеру', () => {
    const { container } = render(
      <ZoneRectLayer
        view={view}
        zones={[zone]}
        selectedZoneId="zone-1"
        editable
      />,
    )
    const group = screen.getByTestId('zone-rect-zone-1')
    expect(group).toHaveAttribute('data-selected', 'true')
    expect(group).toHaveAttribute('data-width', '10.0000')
    const rect = group.querySelector('rect')!
    expect(rect.getAttribute('x')).toBe('350')
    expect(rect.getAttribute('y')).toBe('250')
    expect(rect.getAttribute('width')).toBe('100')
    expect(rect.getAttribute('height')).toBe('50')
    expect(screen.getByTestId('zone-resize-handles')).toBeInTheDocument()
    expect(screen.getAllByTestId(/zone-resize-handle-/)).toHaveLength(8)
    // Отдельного canvas с независимой камерой нет.
    expect(container.querySelector('canvas')).toBeNull()
  })

  it('обновляет экранные координаты при смене общей камеры', () => {
    const { rerender } = render(<ZoneRectLayer view={view} zones={[zone]} />)
    expect(
      screen.getByTestId('zone-rect-zone-1').querySelector('rect')!.getAttribute('x'),
    ).toBe('350')
    rerender(
      <ZoneRectLayer
        view={{
          camera: { center: { x: 0, y: 0 }, zoom: 20 },
          viewport: { cssWidth: 400, cssHeight: 300, dpr: 1 },
        }}
        zones={[zone]}
      />,
    )
    const rect = screen
      .getByTestId('zone-rect-zone-1')
      .querySelector('rect')!
    expect(rect.getAttribute('x')).toBe('200')
    expect(rect.getAttribute('y')).toBe('150')
    expect(rect.getAttribute('width')).toBe('200')
    expect(rect.getAttribute('height')).toBe('100')
  })

  it('показывает черновик и предпросмотр изменения границ без маркеров в просмотре', () => {
    const { rerender } = render(
      <ZoneRectLayer
        view={view}
        zones={[zone]}
        selectedZoneId="zone-1"
        editable
        draftRect={{ x: 10, y: 5, width: 4, height: 3 }}
        resizePreview={{
          zoneId: 'zone-1',
          rect: { x: 0, y: 0, width: 12, height: 6 },
        }}
      />,
    )
    const group = screen.getByTestId('zone-rect-zone-1')
    expect(group).toHaveAttribute('data-width', '12.0000')
    expect(group).toHaveAttribute('data-height', '6.0000')
    expect(screen.getByTestId('zone-rect-draft')).toHaveAttribute(
      'data-width',
      '4.0000',
    )

    rerender(
      <ZoneRectLayer view={view} zones={[zone]} editable={false} />,
    )
    expect(screen.getByTestId('zone-rect-zone-1')).toBeInTheDocument()
    expect(screen.queryByTestId('zone-resize-handles')).toBeNull()
    expect(screen.queryByTestId('zone-rect-draft')).toBeNull()
  })

  it('не рисует слой без состояния общей камеры', () => {
    render(<ZoneRectLayer view={null} zones={[zone]} />)
    expect(screen.queryByTestId('zone-rect-layer')).toBeNull()
  })
})
