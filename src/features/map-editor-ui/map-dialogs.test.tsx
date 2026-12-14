import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { makeMap } from '@/test/fixtures'
import type { ImportConflict } from '@/storage/repository'
import { MapDialogs } from './map-dialogs'
import type { MapDocumentsController } from './use-map-documents'

function conflictOf(
  incoming: ReturnType<typeof makeMap>,
  existing: ReturnType<typeof makeMap> | null,
  reason: ImportConflict['reason'] = 'exists',
): ImportConflict {
  return {
    status: 'conflict',
    document: { kind: 'map', version: 1, data: incoming },
    kind: 'map',
    id: incoming.id,
    existing,
    reason,
  }
}

function stubDocuments(conflict: ImportConflict | null): MapDocumentsController {
  return {
    pendingReplacement: null,
    pendingImport: conflict,
    busy: false,
    resolveImportConflict: vi.fn(async () => {}),
    cancelPendingReplacement: vi.fn(),
    confirmPendingReplacement: vi.fn(),
  } as unknown as MapDocumentsController
}

describe('диалог конфликта импорта', () => {
  it('показывает различия актуального и входящего снимков, включая повторное изменение', async () => {
    const existing = makeMap()
    const incoming = makeMap({ omitPointIds: ['point-room'] })
    const documents = stubDocuments(conflictOf(incoming, existing))
    const { rerender } = render(<MapDialogs documents={documents} />)

    const dialog = await screen.findByTestId('import-conflict-dialog')
    expect(dialog).toHaveAttribute('role', 'dialog')
    expect(screen.getByTestId('conflict-existing-summary')).toHaveTextContent('100 × 100 м')
    expect(screen.queryByTestId('conflict-diff-map:bounds')).not.toBeInTheDocument()
    expect(screen.getByTestId('conflict-diff-map:points')).toHaveTextContent('отличается')
    const removedPoint = screen.getByTestId('conflict-diff-point:point-room')
    expect(removedPoint).toHaveTextContent('только в хранилище')
    expect(removedPoint).toHaveTextContent('Зал')
    expect(removedPoint).not.toHaveTextContent('Точка point-room (совпадает)')

    const newer = makeMap()
    newer.bounds.width = 123
    const changedDocuments = stubDocuments(conflictOf(incoming, newer, 'changed'))
    rerender(<MapDialogs documents={changedDocuments} />)

    await waitFor(() =>
      expect(screen.getByTestId('conflict-existing-summary')).toHaveTextContent(
        '123 × 100 м',
      ),
    )
    const boundsDiff = screen.getByTestId('conflict-diff-map:bounds')
    expect(boundsDiff).toHaveTextContent('отличается')
    expect(boundsDiff).toHaveTextContent('Входящая:')
    expect(boundsDiff).toHaveTextContent('100 × 100 м')
    expect(boundsDiff).toHaveTextContent('В хранилище:')
    expect(boundsDiff).toHaveTextContent('123 × 100 м')
    expect(screen.getByTestId('conflict-diff-point:point-room')).toHaveTextContent(
      'только в хранилище',
    )

    const newest = makeMap()
    newest.bounds.width = 123
    newest.name = 'Ещё одна версия'
    rerender(
      <MapDialogs documents={stubDocuments(conflictOf(incoming, newest, 'changed'))} />,
    )
    await waitFor(() =>
      expect(screen.getByTestId('conflict-existing-summary')).toHaveTextContent(
        'Ещё одна версия',
      ),
    )
    expect(screen.getByTestId('conflict-diff-map:name')).toHaveTextContent('отличается')
  }, 60000)

  it('закрывается по Escape с отменой и возвращает фокус', async () => {
    const trigger = document.createElement('button')
    trigger.textContent = 'Открыть'
    document.body.appendChild(trigger)
    trigger.focus()
    const resolve = vi.fn(async () => {})
    const documents = {
      ...(stubDocuments(conflictOf(makeMap({ omitPointIds: ['point-room'] }), makeMap())) as object),
      resolveImportConflict: resolve,
    } as unknown as MapDocumentsController
    const { rerender } = render(<MapDialogs documents={documents} />)
    const dialog = await screen.findByTestId('import-conflict-dialog')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' })
    await waitFor(() => expect(resolve).toHaveBeenCalledWith('cancel'))
    rerender(
      <MapDialogs
        documents={{
          ...(stubDocuments(null) as object),
          resolveImportConflict: resolve,
        } as unknown as MapDocumentsController}
      />,
    )
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    trigger.remove()
  }, 60000)
})

describe('запасной возврат фокуса конфликта импорта', () => {
  it('возвращает фокус на кнопку импорта, даже если она временно недоступна', async () => {
    const trigger = document.createElement('button')
    trigger.dataset.testid = 'map-import-button'
    trigger.textContent = 'Импорт JSON'
    trigger.disabled = true
    document.body.appendChild(trigger)
    const resolve = vi.fn(async () => {})
    const openDocs = {
      ...(stubDocuments(conflictOf(makeMap({ omitPointIds: ['point-room'] }), makeMap())) as object),
      resolveImportConflict: resolve,
    } as unknown as MapDocumentsController
    const { rerender } = render(<MapDialogs documents={openDocs} />)
    const dialog = await screen.findByTestId('import-conflict-dialog')
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(document.activeElement ?? dialog, { key: 'Escape' })
    await waitFor(() => expect(resolve).toHaveBeenCalledWith('cancel'))
    rerender(
      <MapDialogs
        documents={{
          ...(stubDocuments(null) as object),
          resolveImportConflict: resolve,
        } as unknown as MapDocumentsController}
      />,
    )
    trigger.disabled = false
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    trigger.remove()
  }, 60000)
})
