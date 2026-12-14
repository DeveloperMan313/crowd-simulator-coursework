import 'fake-indexeddb/auto'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MapsPage } from '@/routes/maps'
import { useEditorStore } from '@/state/editorStore'
import { getDatabase } from '@/storage/db'

beforeEach(async () => {
  useEditorStore.getState().clearMapDraft()
  useEditorStore.getState().clearGroupDraft()
  useEditorStore.getState().clearScheduleDraft()
  useEditorStore.getState().clearImportConflict()
  await getDatabase().maps.clear()
})

afterEach(async () => {
  cleanup()
  await getDatabase().maps.clear()
})

describe('страница /maps', () => {
  it('создаёт карту, сохраняет в IndexedDB и открывает после повторного входа', async () => {
    const first = render(<MapsPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'Карты' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Название новой карты'), {
      target: { value: 'Тестовый этаж' },
    })
    fireEvent.change(screen.getByLabelText('Ширина новой карты'), {
      target: { value: '120' },
    })
    fireEvent.change(screen.getByLabelText('Высота новой карты'), {
      target: { value: '80' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать карту' }))

    await waitFor(() =>
      expect(screen.getByTestId('map-work-area')).toHaveAttribute('data-map-id', expect.any(String)),
    )
    const mapId = screen.getByTestId('map-work-area').getAttribute('data-map-id')
    expect(mapId).toBeTruthy()
    expect(screen.getByTestId('map-work-area')).toHaveAttribute('data-map-id', mapId!)
    expect(screen.getByTestId('map-status')).toHaveTextContent('Не сохранено')

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('map-notice')).toHaveTextContent('сохранена'),
    )
    expect(screen.getByTestId('map-status')).toHaveTextContent('Сохранено')
    const stored = await getDatabase().maps.get(mapId!)
    expect(stored).toMatchObject({
      name: 'Тестовый этаж',
      bounds: { x: 0, y: 0, width: 120, height: 80 },
    })

    first.unmount()
    useEditorStore.getState().clearMapDraft()
    render(<MapsPage />)
    const select = await screen.findByLabelText('Сохранённые карты')
    await waitFor(() =>
      expect(
        Array.from(select.querySelectorAll('option')).some(
          (option) => option.value === mapId,
        ),
      ).toBe(true),
    )
    fireEvent.change(select, { target: { value: mapId } })
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('map-work-area')).toHaveAttribute('data-map-id', mapId!),
    )
    expect(screen.getByTestId('map-status')).toHaveTextContent('Сохранено')
  }, 15000)

  it('показывает инструменты, фиксирует тип черновика и сбрасывает его по Esc', async () => {
    render(<MapsPage />)
    fireEvent.change(screen.getByLabelText('Название новой карты'), {
      target: { value: 'Черчение' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать карту' }))
    await waitFor(() =>
      expect(screen.getByTestId('map-work-area')).toHaveAttribute('data-map-id', expect.any(String)),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Новое препятствие' }))
    expect(screen.getByTestId('map-work-area')).toHaveAttribute(
      'data-mode',
      'create-obstacle',
    )
    expect(screen.getByTestId('draft-type')).toHaveTextContent('открытая стена')

    fireEvent.click(screen.getByLabelText('Замкнутое препятствие'))
    expect(screen.getByTestId('draft-type')).toHaveTextContent('открытая стена')

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.getByTestId('map-work-area')).toHaveAttribute('data-mode', 'select'),
    )

    fireEvent.change(screen.getByLabelText('Шаг сетки'), { target: { value: '0.5' } })
    expect(screen.getByLabelText('Шаг сетки')).toHaveValue(0.5)
    fireEvent.click(screen.getByLabelText('Привязка к сетке'))
    expect(screen.getByLabelText('Привязка к сетке')).not.toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'Новое препятствие' }))
    expect(screen.getByTestId('draft-type')).toHaveTextContent('замкнутый')
  }, 15000)

  it('правит параметры карты через панель с историей', async () => {
    render(<MapsPage />)
    fireEvent.change(screen.getByLabelText('Название новой карты'), {
      target: { value: 'Правка' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать карту' }))
    await waitFor(() =>
      expect(screen.getByTestId('map-work-area')).toHaveAttribute('data-map-id', expect.any(String)),
    )

    fireEvent.change(screen.getByLabelText('Имя карты'), {
      target: { value: 'Переименованная' },
    })
    fireEvent.change(screen.getByLabelText('Ширина карты'), {
      target: { value: '150' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить размеры' }))
    expect(screen.getByTestId('map-stats')).toHaveTextContent('150.00 × 100.00 м')

    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
    expect(screen.getByTestId('map-stats')).toHaveTextContent('100.00 × 100.00 м')
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(screen.getByTestId('map-stats')).toHaveTextContent('150.00 × 100.00 м')

    fireEvent.change(screen.getByLabelText('Граница X'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Ширина карты'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: 'Применить размеры' }))
    expect(screen.getByTestId('editor-issue')).toHaveTextContent('INVALID_MAP')
  }, 15000)

  it('удерживает фокус в модальном диалоге, блокирует фон и возвращает фокус', async () => {
    render(<MapsPage />)
    fireEvent.change(screen.getByLabelText('Название новой карты'), {
      target: { value: 'Модальная' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать карту' }))
    await waitFor(() =>
      expect(screen.getByTestId('map-work-area')).toHaveAttribute(
        'data-map-id',
        expect.any(String),
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('map-notice')).toHaveTextContent('сохранена'),
    )
    fireEvent.change(screen.getByLabelText('Имя карты'), {
      target: { value: 'Изменена' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить размеры' }))
    expect(screen.getByTestId('map-status')).toHaveTextContent('Не сохранено')

    const createButton = screen.getByRole('button', { name: 'Создать карту' })
    createButton.focus()
    fireEvent.click(createButton)
    const dialog = await screen.findByTestId('unsaved-dialog')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    expect(dialog).toHaveAttribute('role', 'dialog')
    expect(screen.getByLabelText('Инструменты карты')).toHaveAttribute('inert')
    expect(document.querySelector('main')).toHaveAttribute('inert')

    // Горячие клавиши редактора не должны менять фон под диалогом.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(useEditorStore.getState().maps.draft?.name).toBe('Изменена')

    // Фокус остаётся внутри диалога при переборе Tab.
    for (let index = 0; index < 6; index += 1) {
      const active = document.activeElement
      if (active instanceof HTMLElement) {
        fireEvent.keyDown(active, { key: 'Tab', code: 'Tab', bubbles: true })
      }
      expect(dialog.contains(document.activeElement)).toBe(true)
    }

    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByTestId('unsaved-dialog')).not.toBeInTheDocument(),
    )
    expect(useEditorStore.getState().maps.draft?.name).toBe('Изменена')
    expect(document.activeElement).toBe(createButton)
  }, 15000)

})
