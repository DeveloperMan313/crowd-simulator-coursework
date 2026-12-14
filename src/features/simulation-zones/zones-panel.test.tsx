import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ZoneAnalyticsConfig,
  ZoneAnalyticsSummary,
} from '@/engine/analytics'
import { ZonesPanel } from './zones-panel'

const zone: ZoneAnalyticsConfig = {
  id: 'zone-1',
  name: 'Входная зона',
  rect: { x: 0, y: 0, width: 10, height: 5 },
  observationWindow: {
    from: '2026-05-01T09:00',
    to: '2026-05-01T10:00',
  },
}

const otherZone: ZoneAnalyticsConfig = {
  id: 'zone-2',
  name: 'Зона ожидания',
  rect: { x: 20, y: 20, width: 4, height: 4 },
  observationWindow: {
    from: '2026-05-01T09:00',
    to: '2026-05-01T10:00',
  },
}

const summary: ZoneAnalyticsSummary = {
  config: zone,
  metrics: {
    averageDensity: 0.1,
    peakDensity: 0.2,
    completedVisits: 2,
    completedVisitDurationsS: [2, 3],
    entrances: 3,
    exits: 2,
    averageSpeedMps: 1.2,
  },
  averageVisitDurationS: 2.5,
  observedDurationS: 10,
}

const otherSummary: ZoneAnalyticsSummary = {
  config: otherZone,
  metrics: {
    averageDensity: 0,
    peakDensity: 0,
    completedVisits: 0,
    completedVisitDurationsS: [],
    entrances: 0,
    exits: 0,
    averageSpeedMps: 0,
  },
  averageVisitDurationS: 0,
  observedDurationS: 10,
}

function baseProps(
  overrides: Partial<React.ComponentProps<typeof ZonesPanel>> = {},
): React.ComponentProps<typeof ZonesPanel> {
  return {
    phase: 'setup',
    zones: [zone, otherZone],
    summaries: [summary, otherSummary],
    selectedZoneId: 'zone-1',
    mode: 'select',
    currentModelTimeMs: 1_000,
    onSelectZone: vi.fn(),
    onModeChange: vi.fn(),
    onUpdateZone: vi.fn(),
    onDeleteZone: vi.fn(),
    onExport: vi.fn(),
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
})

describe('панель зон аналитики', () => {
  it('до старта правит имя, границы и окно без подтверждения', () => {
    const onUpdateZone = vi.fn()
    render(<ZonesPanel {...baseProps({ onUpdateZone })} />)
    expect(screen.getByTestId('zones-panel')).toHaveAttribute(
      'data-phase',
      'setup',
    )
    expect(screen.getByTestId('zone-name-input')).toHaveValue('Входная зона')

    fireEvent.change(screen.getByTestId('zone-name-input'), {
      target: { value: '  Новая зона  ' },
    })
    fireEvent.change(screen.getByTestId('zone-x-input'), {
      target: { value: '1.5' },
    })
    fireEvent.change(screen.getByTestId('zone-y-input'), {
      target: { value: '2' },
    })
    fireEvent.change(screen.getByTestId('zone-width-input'), {
      target: { value: '4' },
    })
    fireEvent.change(screen.getByTestId('zone-height-input'), {
      target: { value: '3' },
    })
    fireEvent.change(screen.getByTestId('zone-window-to-input'), {
      target: { value: '2026-05-01T11:00' },
    })
    fireEvent.click(screen.getByTestId('zone-save-button'))

    expect(onUpdateZone).toHaveBeenCalledTimes(1)
    expect(onUpdateZone).toHaveBeenCalledWith(
      {
        id: 'zone-1',
        name: 'Новая зона',
        rect: { x: 1.5, y: 2, width: 4, height: 3 },
        observationWindow: {
          from: '2026-05-01T09:00',
          to: '2026-05-01T11:00',
        },
      },
      1_000,
    )
    expect(screen.queryByTestId('zone-confirm-dialog')).toBeNull()
  })

  it('показывает ошибки полей и не вызывает действие при невалидных границах', () => {
    const onUpdateZone = vi.fn()
    render(<ZonesPanel {...baseProps({ onUpdateZone })} />)
    fireEvent.change(screen.getByTestId('zone-width-input'), {
      target: { value: '0' },
    })
    fireEvent.change(screen.getByTestId('zone-window-to-input'), {
      target: { value: '2026-05-01T08:00' },
    })
    fireEvent.click(screen.getByTestId('zone-save-button'))
    expect(onUpdateZone).not.toHaveBeenCalled()
    expect(screen.getByTestId('zone-width-input-error')).toBeInTheDocument()
    expect(screen.getByTestId('zone-window-to-input-error')).toBeInTheDocument()
  })

  it('до старта удаляет выбранную зону сразу', () => {
    const onDeleteZone = vi.fn()
    render(<ZonesPanel {...baseProps({ onDeleteZone })} />)
    fireEvent.click(screen.getByTestId('zone-delete-button'))
    expect(onDeleteZone).toHaveBeenCalledWith('zone-1', 1_000)
  })

  it('на паузе показывает показатели с единицами, среднее время и экспорт', () => {
    const onExport = vi.fn()
    render(
      <ZonesPanel
        {...baseProps({ phase: 'paused', onExport })}
      />,
    )
    const metrics = screen.getByTestId('zone-metrics')
    expect(metrics).toHaveTextContent('Средняя плотность')
    expect(metrics).toHaveTextContent('0.100 чел/м²')
    expect(metrics).toHaveTextContent('Пиковая плотность')
    expect(metrics).toHaveTextContent('0.200 чел/м²')
    expect(metrics).toHaveTextContent('1.20 м/с')
    expect(metrics).toHaveTextContent('Среднее время посещения')
    expect(metrics).toHaveTextContent('2.50 с')
    expect(metrics).toHaveTextContent('Фактическое наблюдение')
    expect(metrics).toHaveTextContent('10.00 с')
    const displayed = (label: string) =>
      screen.getByText(label).nextElementSibling?.textContent
    expect(displayed('Входы')).toBe('3 шт.')
    expect(displayed('Выходы')).toBe('2 шт.')
    expect(metrics).toHaveTextContent('3 шт.')
    expect(metrics).not.toHaveTextContent('3 чел.')
    expect(metrics).not.toHaveTextContent('2 чел.')
    expect(metrics).toHaveTextContent('2 шт.')
    expect(metrics).toHaveTextContent('2.00 с, 3.00 с')
    fireEvent.click(screen.getByTestId('zones-export-button'))
    expect(onExport).toHaveBeenCalledTimes(1)
  })

  it('на паузе требует подтверждение сброса именно изменяемой зоны, отмена не меняет зоны', () => {
    const onUpdateZone = vi.fn()
    render(
      <ZonesPanel
        {...baseProps({
          phase: 'paused',
          onUpdateZone,
          currentModelTimeMs: 5_000,
        })}
      />,
    )
    fireEvent.change(screen.getByTestId('zone-name-input'), {
      target: { value: 'Изменённая зона' },
    })
    fireEvent.click(screen.getByTestId('zone-save-button'))
    expect(onUpdateZone).not.toHaveBeenCalled()
    expect(screen.getByTestId('zone-confirm-dialog')).toHaveTextContent(
      'Изменённая зона',
    )
    expect(screen.getByTestId('zone-confirm-dialog')).toHaveTextContent(
      'zone-1',
    )
    expect(screen.getByTestId('zone-confirm-dialog')).toHaveTextContent(
      'остальные зоны не изменятся',
    )

    fireEvent.click(screen.getByTestId('zone-confirm-cancel'))
    expect(screen.queryByTestId('zone-confirm-dialog')).toBeNull()
    expect(onUpdateZone).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('zone-save-button'))
    fireEvent.click(screen.getByTestId('zone-confirm-accept'))
    expect(onUpdateZone).toHaveBeenCalledTimes(1)
    expect(onUpdateZone).toHaveBeenCalledWith(
      { ...zone, name: 'Изменённая зона' },
      5_000,
    )
  })

  it('закрывает подтверждение при возобновлении и не применяет отложенную запись после повторной паузы', () => {
    const onUpdateZone = vi.fn()
    const first = render(
      <ZonesPanel
        {...baseProps({
          phase: 'paused',
          onUpdateZone,
          currentModelTimeMs: 5_000,
        })}
      />,
    )
    fireEvent.change(screen.getByTestId('zone-width-input'), {
      target: { value: '6' },
    })
    fireEvent.click(screen.getByTestId('zone-save-button'))
    expect(screen.getByTestId('zone-confirm-dialog')).toBeInTheDocument()

    first.rerender(
      <ZonesPanel
        {...baseProps({
          phase: 'running',
          onUpdateZone,
          currentModelTimeMs: 6_000,
        })}
      />,
    )
    expect(screen.queryByTestId('zone-confirm-dialog')).toBeNull()
    expect(screen.queryByTestId('zone-confirm-accept')).toBeNull()

    first.rerender(
      <ZonesPanel
        {...baseProps({
          phase: 'paused',
          onUpdateZone,
          currentModelTimeMs: 7_000,
        })}
      />,
    )
    expect(screen.queryByTestId('zone-confirm-dialog')).toBeNull()
    expect(screen.queryByTestId('zone-confirm-accept')).toBeNull()
    expect(onUpdateZone).not.toHaveBeenCalled()
  })

  it('закрывает подтверждение удаления при выходе из паузы', () => {
    const onDeleteZone = vi.fn()
    const view = render(
      <ZonesPanel
        {...baseProps({
          phase: 'paused',
          onDeleteZone,
          currentModelTimeMs: 6_000,
        })}
      />,
    )
    fireEvent.click(screen.getByTestId('zone-delete-button'))
    expect(screen.getByTestId('zone-confirm-dialog')).toBeInTheDocument()
    view.rerender(
      <ZonesPanel
        {...baseProps({
          phase: 'completed',
          onDeleteZone,
          currentModelTimeMs: 6_000,
        })}
      />,
    )
    expect(screen.queryByTestId('zone-confirm-dialog')).toBeNull()
    expect(screen.queryByTestId('zone-confirm-accept')).toBeNull()
    expect(onDeleteZone).not.toHaveBeenCalled()
  })

  it('на паузе удаляет только выбранную зону после подтверждения', () => {
    const onDeleteZone = vi.fn()
    render(
      <ZonesPanel
        {...baseProps({
          phase: 'paused',
          onDeleteZone,
          currentModelTimeMs: 6_000,
        })}
      />,
    )
    fireEvent.click(screen.getByTestId('zone-delete-button'))
    expect(onDeleteZone).not.toHaveBeenCalled()
    expect(screen.getByTestId('zone-confirm-dialog')).toHaveTextContent(
      'Удалить зону',
    )
    fireEvent.click(screen.getByTestId('zone-confirm-cancel'))
    expect(onDeleteZone).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('zone-delete-button'))
    fireEvent.click(screen.getByTestId('zone-confirm-accept'))
    expect(onDeleteZone).toHaveBeenCalledTimes(1)
    expect(onDeleteZone).toHaveBeenCalledWith('zone-1', 6_000)
  })

  it('во время движения оставляет только просмотр без экспорта и правки', () => {
    render(<ZonesPanel {...baseProps({ phase: 'running' })} />)
    expect(screen.getByTestId('zones-readonly-notice')).toBeInTheDocument()
    expect(screen.getByTestId('zones-mode-select')).toBeDisabled()
    expect(screen.getByTestId('zones-mode-create')).toBeDisabled()
    expect(screen.getByTestId('zone-name-input')).toBeDisabled()
    expect(screen.getByTestId('zone-width-input')).toBeDisabled()
    expect(screen.getByTestId('zone-save-button')).toBeDisabled()
    expect(screen.getByTestId('zone-delete-button')).toBeDisabled()
    expect(screen.queryByTestId('zones-export-button')).toBeNull()
    expect(screen.queryByTestId('zone-metrics')).toBeNull()
    expect(screen.getByTestId('zone-list-item-zone-1')).toBeInTheDocument()
  })
})
