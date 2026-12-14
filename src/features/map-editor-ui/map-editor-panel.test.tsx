import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createMapEditor, type MapEditorController } from '@/features/map-editor'
import { makeMap } from '@/test/fixtures'
import { MapEditorPanel } from './map-editor-panel'
import type { MapDocumentsController } from './use-map-documents'

function setupEditor(options: { invalidBounds?: boolean } = {}): MapEditorController {
  let current = makeMap()
  const editor = createMapEditor({
    getMap: () => current,
    setMap: (next) => {
      current = next
    },
  })
  if (options.invalidBounds) {
    editor.updateMapProperties({ bounds: { x: 0, y: 0, width: 10, height: 100 } })
  }
  return editor
}

function stubDocuments(
  overrides: Partial<MapDocumentsController> = {},
): MapDocumentsController {
  return {
    repository: {} as never,
    storedMaps: [],
    storageDiagnostics: [],
    loadingMaps: false,
    busy: false,
    notice: null,
    dismissNotice: () => {},
    pendingReplacement: null,
    pendingImport: null,
    hasUnsavedChanges: false,
    hasUnfinishedDraft: false,
    refreshMaps: async () => {},
    createMap: () => true,
    openStoredMap: () => {},
    importMapJson: () => true,
    importMapFile: async () => {},
    saveCurrentMap: async () => {},
    downloadCurrentMap: () => {},
    confirmPendingReplacement: () => {},
    cancelPendingReplacement: () => {},
    resolveImportConflict: async () => {},
    ...overrides,
  } as MapDocumentsController
}

describe('панель редактора карт', () => {
  it('валидирует поля точки независимо и не теряет ошибку имени', () => {
    const editor = setupEditor()
    editor.selectPoint('point-start')
    render(<MapEditorPanel editor={editor} documents={stubDocuments()} />)

    const nameInput = screen.getByLabelText('Название выбранной точки')
    fireEvent.change(nameInput, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(screen.getByTestId('point-name-error')).toBeInTheDocument()
    expect(editor.issue?.code).toBe('INVALID_POINT')
    expect(editor.map?.points[0]?.name).toBe('Вход')
    expect(nameInput).toHaveValue('')

    fireEvent.change(screen.getByLabelText('Вместимость помещения'), {
      target: { value: '501' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(screen.getByTestId('point-name-error')).toBeInTheDocument()
    expect(editor.issue?.code).toBe('INVALID_POINT')
    expect(nameInput).toHaveValue('')
    expect(editor.map?.points[0]?.name).toBe('Вход')
    expect(editor.map?.points[0]?.room.capacity).toBe(500)

    fireEvent.change(nameInput, { target: { value: 'Новая дверь' } })
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(screen.queryByTestId('point-name-error')).not.toBeInTheDocument()
    expect(editor.map?.points[0]?.name).toBe('Новая дверь')
    expect(editor.map?.points[0]?.room.capacity).toBe(501)
  }, 60000)

  it('показывает независимую ошибку параметров помещения', () => {
    const editor = setupEditor()
    editor.selectPoint('point-start')
    render(<MapEditorPanel editor={editor} documents={stubDocuments()} />)

    fireEvent.change(screen.getByLabelText('Вместимость помещения'), {
      target: { value: '0' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    expect(screen.getByTestId('point-room-errors')).toHaveTextContent(/Too small|больше/i)
    expect(editor.map?.points[0]?.room.capacity).toBe(500)
    expect(editor.issue?.code).toBe('INVALID_POINT')
  }, 60000)

  it('блокирует скачивание невалидной карты и объясняет причину', () => {
    const editor = setupEditor({ invalidBounds: true })
    render(
      <MapEditorPanel
        editor={editor}
        documents={stubDocuments({ hasUnsavedChanges: true })}
      />,
    )
    expect(editor.validation?.valid).toBe(false)
    expect(screen.getByRole('button', { name: 'Скачать JSON' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(screen.getByTestId('documents-block-reason')).toHaveTextContent(
      'POINT_OUTSIDE_BOUNDS',
    )
    expect(screen.getByTestId('map-validation')).toHaveTextContent('POINT_OUTSIDE_BOUNDS')
  }, 60000)

  it('показывает шаг видимой сетки и origin с учётом масштаба', () => {
    const editor = setupEditor()
    editor.updateMapProperties({ bounds: { x: 3, y: 2, width: 100, height: 100 } })
    editor.setGridStep(7)
    editor.setViewZoom(8.29)
    render(<MapEditorPanel editor={editor} documents={stubDocuments()} />)
    expect(screen.getByTestId('grid-info')).toHaveTextContent(
      'через 7 м от начала (3; 2) м',
    )
  }, 60000)
})
