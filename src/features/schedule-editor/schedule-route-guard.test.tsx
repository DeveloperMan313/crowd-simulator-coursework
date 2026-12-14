import 'fake-indexeddb/auto'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import {
  GROUP_ID,
  ROOM_POINT_ID,
  START_POINT_ID,
  makeGroup,
  makeMap,
  makeSchedule,
} from '@/test/fixtures'
import { useEditorStore } from '@/state/editorStore'
import { getDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'

configure({ asyncUtilTimeout: 8000 })

const TEST_TIMEOUT_MS = 30000

function renderRoute(initialPath: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

beforeEach(async () => {
  useEditorStore.getState().clearScheduleDraft()
  useEditorStore.getState().clearImportConflict()
  await getDatabase().maps.clear()
  await getDatabase().groups.clear()
  await getDatabase().schedules.clear()
})

afterEach(async () => {
  vi.restoreAllMocks()
  cleanup()
  await getDatabase().maps.clear()
  await getDatabase().groups.clear()
  await getDatabase().schedules.clear()
})

describe('защита SPA-ухода с /schedules', () => {
  it('предлагает остаться, сохранить и перейти или отбросить правки', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(
      makeSchedule({
        id: 'schedule-nav',
        name: 'Оригинал',
        records: [
          {
            id: 'record-1',
            groupId: GROUP_ID,
            destinationPointId: ROOM_POINT_ID,
            interval: { start: '09:00', end: '10:00' },
            rule: { kind: 'date', date: '2026-05-01' },
          },
        ],
        startPointId: START_POINT_ID,
      }),
    )

    const router = renderRoute('/schedules')
    await waitFor(() =>
      expect(
        Array.from(
          (screen.getByLabelText('Сохранённые расписания') as HTMLSelectElement)
            .options,
        ).some((option) => option.value === 'schedule-nav'),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-nav',
      ),
    )

    fireEvent.change(screen.getByLabelText('Имя расписания'), {
      target: { value: 'Несохранённая правка' },
    })
    expect(screen.getByTestId('schedule-status')).toHaveTextContent('Не сохранено')

    fireEvent.click(screen.getByRole('link', { name: 'Симуляция' }))
    const stayDialog = await screen.findByTestId('navigation-unsaved-dialog')
    expect(router.state.location.pathname).toBe('/schedules')
    await waitFor(() =>
      expect(screen.getByTestId('schedules-background')).toHaveAttribute(
        'inert',
      ),
    )
    fireEvent.click(within(stayDialog).getByRole('button', { name: 'Остаться' }))
    await waitFor(() =>
      expect(screen.queryByTestId('navigation-unsaved-dialog')).toBeNull(),
    )
    expect(router.state.location.pathname).toBe('/schedules')
    expect(screen.getByLabelText('Имя расписания')).toHaveValue(
      'Несохранённая правка',
    )

    fireEvent.click(screen.getByRole('link', { name: 'Симуляция' }))
    const saveDialog = await screen.findByTestId('navigation-unsaved-dialog')
    fireEvent.click(
      within(saveDialog).getByRole('button', { name: 'Сохранить и перейти' }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/simulation'),
    )
    expect((await repo.getSchedule('schedule-nav'))?.name).toBe(
      'Несохранённая правка',
    )
    expect(useEditorStore.getState().schedules.dirty).toBe(false)
    const unloadAfterSave = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadAfterSave)
    expect(unloadAfterSave.defaultPrevented).toBe(false)

    fireEvent.click(screen.getByRole('link', { name: 'Расписания' }))
    await screen.findByRole('heading', { level: 1, name: 'Расписания' })
    await waitFor(() =>
      expect(
        Array.from(
          (screen.getByLabelText('Сохранённые расписания') as HTMLSelectElement)
            .options,
        ).some((option) => option.value === 'schedule-nav'),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-nav',
      ),
    )
    fireEvent.change(screen.getByLabelText('Имя расписания'), {
      target: { value: 'Будет отброшено' },
    })
    fireEvent.click(screen.getByRole('link', { name: 'Симуляция' }))
    const discardDialog = await screen.findByTestId('navigation-unsaved-dialog')
    fireEvent.click(
      within(discardDialog).getByRole('button', {
        name: 'Продолжить без сохранения',
      }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/simulation'),
    )
    expect((await repo.getSchedule('schedule-nav'))?.name).toBe(
      'Несохранённая правка',
    )
    expect(useEditorStore.getState().schedules.dirty).toBe(false)
    expect(useEditorStore.getState().schedules.draft?.name).toBe(
      'Несохранённая правка',
    )
    const unloadAfterDiscard = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unloadAfterDiscard)
    expect(unloadAfterDiscard.defaultPrevented).toBe(false)

    // Новый несохранённый черновик при отбрасывании закрывается, а не остаётся.
    fireEvent.click(screen.getByRole('link', { name: 'Расписания' }))
    await screen.findByRole('heading', { level: 1, name: 'Расписания' })
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Карта нового расписания') as HTMLSelectElement)
          .disabled,
      ).toBe(false),
    )
    fireEvent.change(screen.getByLabelText('Название нового расписания'), {
      target: { value: 'Новый черновик' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать расписание' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        expect.any(String),
      ),
    )
    fireEvent.click(screen.getByRole('link', { name: 'Симуляция' }))
    const newDialog = await screen.findByTestId('navigation-unsaved-dialog')
    fireEvent.click(
      within(newDialog).getByRole('button', {
        name: 'Продолжить без сохранения',
      }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/simulation'),
    )
    expect(useEditorStore.getState().schedules.draft).toBeNull()
  }, TEST_TIMEOUT_MS)

  it('остаётся на странице, если во время «Сохранить и перейти» появилась новая правка', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(
      makeSchedule({
        id: 'schedule-nav-late-edit',
        name: 'Оригинал',
        records: [
          {
            id: 'record-1',
            groupId: GROUP_ID,
            destinationPointId: ROOM_POINT_ID,
            interval: { start: '09:00', end: '10:00' },
            rule: { kind: 'date', date: '2026-05-01' },
          },
        ],
        startPointId: START_POINT_ID,
      }),
    )

    const router = renderRoute('/schedules')
    await waitFor(() =>
      expect(
        Array.from(
          (screen.getByLabelText('Сохранённые расписания') as HTMLSelectElement)
            .options,
        ).some((option) => option.value === 'schedule-nav-late-edit'),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-nav-late-edit',
      ),
    )
    fireEvent.change(screen.getByLabelText('Имя расписания'), {
      target: { value: 'Снимок A' },
    })

    let releaseReads!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseReads = resolve
    })
    const originalReadMaps = LocalRepository.prototype.readMaps
    const readMapsSpy = vi
      .spyOn(LocalRepository.prototype, 'readMaps')
      .mockImplementationOnce(async function (this: LocalRepository) {
        const value = await originalReadMaps.call(this)
        await gate
        return value
      })

    fireEvent.click(screen.getByRole('link', { name: 'Симуляция' }))
    const dialog = await screen.findByTestId('navigation-unsaved-dialog')
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Сохранить и перейти' }),
    )
    await waitFor(() => expect(readMapsSpy).toHaveBeenCalled())

    // Другой потребитель стора добавляет правку, пока сохранение ещё идёт.
    act(() => {
      useEditorStore.getState().updateScheduleDraft((draft) => ({
        ...draft,
        name: 'Поздняя правка B',
      }))
    })
    releaseReads()
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent(
        'переход отменён',
      ),
    )
    await waitFor(() =>
      expect(screen.queryByTestId('navigation-unsaved-dialog')).toBeNull(),
    )
    expect(router.state.location.pathname).toBe('/schedules')
    expect(screen.getByLabelText('Имя расписания')).toHaveValue('Поздняя правка B')
    expect((await repo.getSchedule('schedule-nav-late-edit'))?.name).toBe(
      'Снимок A',
    )
    expect(useEditorStore.getState().schedules.dirty).toBe(true)
  }, TEST_TIMEOUT_MS)
})
