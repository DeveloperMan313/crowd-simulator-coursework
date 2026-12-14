import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { createMapEditor } from '@/features/map-editor'
import { makeMap } from '@/test/fixtures'
import { MapEditorOverlay } from './map-editor-overlay'

function setupEditor() {
  let current = makeMap()
  const editor = createMapEditor({
    getMap: () => current,
    setMap: (next) => {
      current = next
    },
  })
  return editor
}

const view = {
  camera: { center: { x: 50, y: 50 }, zoom: 10 },
  viewport: { cssWidth: 800, cssHeight: 600, dpr: 1 },
}

describe('слой редактора поверх MapCanvas', () => {
  it('рисует вершины, выделение и длину в координатах общей камеры', () => {
    const editor = setupEditor()
    editor.selectObstacle('wall-1')
    const { container, getByTestId } = render(
      <MapEditorOverlay editor={editor} view={view} cursorWorld={null} />,
    )

    expect(getByTestId('overlay-selected-obstacle')).toBeInTheDocument()
    expect(getByTestId('selected-obstacle-length')).toHaveTextContent('Длина: 10.00 м')
    const wallStart = container.querySelector('circle[stroke="var(--canvas-selection)"]')
    expect(wallStart).toBeInTheDocument()
    // Мировая точка (30, 30) при центре (50, 50) и масштабе 10 → (200, 100), ось Y вниз.
    const selectedOutline = getByTestId('overlay-selected-obstacle').querySelector('polyline')
    expect(selectedOutline).toHaveAttribute('points', '200,100 300,100')
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,8}/i)
  })

  it('показывает черновик, превью длины и выбранную вершину', () => {
    const editor = setupEditor()
    editor.startObstacleTool(true)
    editor.addObstacleVertex({ x: 10, y: 10 })
    editor.addObstacleVertex({ x: 20, y: 10 })
    const first = render(
      <MapEditorOverlay editor={editor} view={view} cursorWorld={{ x: 20, y: 20 }} />,
    )
    expect(first.getByTestId('overlay-obstacle-draft')).toBeInTheDocument()
    expect(first.getByTestId('draft-length')).toHaveTextContent('Периметр: 34.14 м')

    first.unmount()
    editor.cancelObstacleDraft()
    editor.selectVertex('wall-1', 0)
    const second = render(
      <MapEditorOverlay editor={editor} view={view} cursorWorld={null} />,
    )
    expect(second.getByTestId('selected-vertex-coordinates')).toHaveTextContent(
      '30.00; 30.00 м',
    )
  })
})
