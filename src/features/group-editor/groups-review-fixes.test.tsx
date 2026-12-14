import 'fake-indexeddb/auto'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GroupsPage } from '@/routes/groups'
import { routeTree } from '@/routeTree.gen'
import { makeGroup } from '@/test/fixtures'
import { useEditorStore } from '@/state/editorStore'
import { getDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'

beforeEach(async () => {
  useEditorStore.getState().clearGroupDraft()
  useEditorStore.getState().clearImportConflict()
  await getDatabase().groups.clear()
})

afterEach(async () => {
  cleanup()
  await getDatabase().groups.clear()
})

function waitUntil<T>(
  callback: () => T | Promise<T>,
  options?: { timeout?: number; interval?: number },
) {
  return waitFor(callback, { timeout: 15_000, ...options })
}

function renderRoute(path = '/groups') {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

const REVIEW_TEST_TIMEOUT_MS = 45_000

describe('исправления ревью этапа 6 для /groups', () => {
  it(
    'обновляет открытую форму участника после замены импорта с теми же ID',
    async () => {
      const repo = new LocalRepository(getDatabase())
      const stored = makeGroup({ id: 'group-same', name: 'Старая', memberIds: ['agent-same'] })
      stored.members[0] = {
      ...stored.members[0]!,
      fullName: 'Иванов Иван Иванович',
      radiusM: 0.25,
      maxSpeedMps: 1.4,
      accelerationMps2: 1.5,
      }
      await repo.saveGroup(stored)
      const incoming = makeGroup({
      id: 'group-same',
      name: 'Новая',
      memberIds: ['agent-same'],
      })
      incoming.members[0] = {
      ...incoming.members[0]!,
      fullName: 'Петрова Мария Сергеевна',
      radiusM: 0.58,
      maxSpeedMps: 1.6,
      accelerationMps2: 1.5,
      }

      render(<GroupsPage />)
      fireEvent.click(await screen.findByLabelText('Открыть группу Старая', {}, { timeout: 15_000 }))
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-group-id', 'group-same')
      fireEvent.click(screen.getByRole('button', { name: 'Изменить участника agent-same' }))
      expect(screen.getByLabelText('ФИО участника')).toHaveValue('Иванов Иван Иванович')
      expect(screen.getByLabelText('Радиус участника, м')).toHaveValue(0.25)

      act(() => {
      useEditorStore.getState().holdImportConflict({
        status: 'conflict',
        kind: 'group',
        id: 'group-same',
        existing: stored,
        reason: 'exists',
        document: { kind: 'group', version: 1, data: incoming },
      })
      })
      const dialog = await screen.findByTestId('import-conflict-dialog', {}, { timeout: 15_000 })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Заменить' }))
      await waitUntil(() => expect(screen.queryByTestId('import-conflict-dialog')).toBeNull())

      await waitUntil(() =>
      expect(screen.getByLabelText('ФИО участника')).toHaveValue('Петрова Мария Сергеевна'),
      )
      expect(screen.getByLabelText('Радиус участника, м')).toHaveValue(0.58)
      expect(screen.getByLabelText('Скорость участника, м/с')).toHaveValue(1.6)

      fireEvent.change(screen.getByLabelText('Ускорение участника, м/с²'), {
      target: { value: '2' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Применить изменения' }))
      expect(useEditorStore.getState().groups.draft?.members[0]).toMatchObject({
      id: 'agent-same',
      fullName: 'Петрова Мария Сергеевна',
      radiusM: 0.58,
      maxSpeedMps: 1.6,
      accelerationMps2: 2,
      })

      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitUntil(() =>
        expect(screen.getByTestId('group-notice')).toHaveTextContent('сохранена'),
      )
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
      expect((await repo.getGroup('group-same'))?.members[0]).toMatchObject({
        id: 'agent-same',
        fullName: 'Петрова Мария Сергеевна',
        radiusM: 0.58,
        maxSpeedMps: 1.6,
        accelerationMps2: 2,
      })
    },
    REVIEW_TEST_TIMEOUT_MS,
  )

  it(
    'модалка удерживает фокус, делает фон недоступным и возвращает фокус после закрытия',
    async () => {
      render(<GroupsPage />)
      fireEvent.change(screen.getByLabelText('Название новой группы'), {
      target: { value: 'Модальная' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
      expect(screen.getByTestId('group-workspace')).toHaveAttribute(
      'data-group-id',
      expect.any(String),
      )

      const createButton = screen.getByRole('button', { name: 'Создать группу' })
      createButton.focus()
      expect(createButton).toHaveFocus()
      fireEvent.click(createButton)

      const dialog = await screen.findByTestId('unsaved-dialog', {}, { timeout: 15_000 })
      expect(screen.getByRole('dialog')).toBe(dialog)
      expect(dialog.contains(document.activeElement)).toBe(true)
      expect(screen.queryByRole('textbox', { name: 'Имя группы' })).toBeNull()
      expect(
      screen.getByTestId('group-workspace').closest('[aria-hidden="true"]'),
      ).not.toBeNull()

      for (let step = 0; step < 8; step += 1) {
      const active = document.activeElement
      expect(active).not.toBeNull()
      expect(dialog.contains(active)).toBe(true)
      fireEvent.keyDown(active!, { key: 'Tab' })
      expect(dialog.contains(document.activeElement)).toBe(true)
      }
      fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
      expect(dialog.contains(document.activeElement)).toBe(true)

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      await waitUntil(() => expect(screen.queryByTestId('unsaved-dialog')).toBeNull())
      expect(createButton).toHaveFocus()
      expect(screen.getByRole('textbox', { name: 'Имя группы' })).toBeInTheDocument()
    },
    REVIEW_TEST_TIMEOUT_MS,
  )

  it(
    'считает неприменённый ввод несохранённым и сохраняет актуальные поля либо блокирует сохранение',
    async () => {
      const repo = new LocalRepository(getDatabase())
      const saved = makeGroup({ id: 'group-input', name: 'Исходная', memberIds: ['agent-1'] })
      await repo.saveGroup(saved)
      render(<GroupsPage />)
      fireEvent.click(await screen.findByLabelText('Открыть группу Исходная', {}, { timeout: 15_000 }))
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')

      fireEvent.change(screen.getByLabelText('Имя группы'), {
      target: { value: 'Введено без применения' },
      })
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-unapplied', 'true')

      fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
      expect(screen.getByTestId('unsaved-dialog')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
      expect(screen.queryByTestId('unsaved-dialog')).toBeNull()
      expect(screen.getByLabelText('Имя группы')).toHaveValue('Введено без применения')

      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitUntil(() =>
      expect(screen.getByTestId('group-notice')).toHaveTextContent('сохранена'),
      )
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')
      expect((await repo.getGroup('group-input'))?.name).toBe('Введено без применения')
      expect(screen.getByRole('heading', { level: 2, name: 'Введено без применения' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Скрыть сообщение' }))

      fireEvent.change(screen.getByLabelText('Имя группы'), { target: { value: '   ' } })
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitUntil(() =>
      expect(screen.getByTestId('group-notice')).toHaveTextContent(
        'Имя группы не может быть пустым',
      ),
      )
      expect(screen.getByTestId('group-notice')).not.toHaveTextContent('сохранена')
      expect((await repo.getGroup('group-input'))?.name).toBe('Введено без применения')
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      fireEvent.change(screen.getByLabelText('Имя группы'), {
      target: { value: 'Введено без применения' },
      })
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')
      fireEvent.click(screen.getByRole('button', { name: 'Скрыть сообщение' }))

      fireEvent.click(screen.getByRole('button', { name: 'Изменить участника agent-1' }))
      fireEvent.change(screen.getByLabelText('ФИО участника'), {
      target: { value: 'Сидорова Мария Петровна' },
      })
      fireEvent.change(screen.getByLabelText('Радиус участника, м'), {
      target: { value: '0.57' },
      })
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitUntil(() =>
        expect(screen.getByTestId('group-notice')).toHaveTextContent('сохранена'),
      )
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
      expect((await repo.getGroup('group-input'))?.members[0]).toMatchObject({
        id: 'agent-1',
        fullName: 'Сидорова Мария Петровна',
        radiusM: 0.57,
      })
      fireEvent.click(screen.getByRole('button', { name: 'Скрыть сообщение' }))

      fireEvent.click(screen.getByRole('button', { name: 'Изменить участника agent-1' }))
      fireEvent.change(screen.getByLabelText('Радиус участника, м'), { target: { value: '0' } })
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitUntil(() =>
      expect(screen.getAllByText('Радиус должен быть положительным конечным числом').length).toBeGreaterThan(0),
      )
      expect(screen.getByTestId('group-notice')).toHaveTextContent(
      'Радиус должен быть положительным конечным числом',
      )
      expect((await repo.getGroup('group-input'))?.members[0]?.radiusM).toBe(0.57)
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')
      fireEvent.click(screen.getByRole('button', { name: 'Скрыть сообщение' }))

      fireEvent.change(screen.getByLabelText('ФИО нового участника'), {
      target: { value: 'Новый Участник Тестовый' },
      })
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitUntil(() =>
      expect(screen.getByTestId('group-notice')).toHaveTextContent(
        'Форма нового участника не применена',
      ),
      )
      expect(screen.getByTestId('group-notice')).not.toHaveTextContent('сохранена')
      expect((await repo.getGroup('group-input'))?.members).toHaveLength(1)
      expect(screen.getByLabelText('ФИО нового участника')).toHaveValue(
      'Новый Участник Тестовый',
      )
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      fireEvent.click(screen.getByRole('button', { name: 'Очистить' }))
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')
    },
    REVIEW_TEST_TIMEOUT_MS,
  )

  it(
    'не сбрасывает неприменённые поля участника при выборе другого участника без решения',
    async () => {
      const repo = new LocalRepository(getDatabase())
      const stored = makeGroup({
        id: 'group-members',
        name: 'Участники',
        memberIds: ['agent-a', 'agent-a2'],
      })
      await repo.saveGroup(stored)
      render(<GroupsPage />)
      fireEvent.click(
        await screen.findByLabelText('Открыть группу Участники', {}, { timeout: 15_000 }),
      )
      fireEvent.click(screen.getByRole('button', { name: 'Изменить участника agent-a' }))
      const originalA = (screen.getByLabelText('ФИО участника') as HTMLInputElement).value
      fireEvent.change(screen.getByLabelText('ФИО участника'), {
        target: { value: 'Новое ФИО agent-a' },
      })
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')

      fireEvent.click(screen.getByRole('button', { name: 'Изменить участника agent-a2' }))
      const dialog = await screen.findByTestId('member-switch-dialog', {}, { timeout: 15_000 })
      expect(dialog).toHaveTextContent('agent-a')
      expect(dialog).toHaveTextContent('agent-a2')
      expect(screen.getByTestId('member-edit-id')).toHaveTextContent('agent-a')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Остаться' }))
      await waitUntil(() => expect(screen.queryByTestId('member-switch-dialog')).toBeNull())
      expect(screen.getByTestId('member-edit-id')).toHaveTextContent('agent-a')
      expect(screen.getByLabelText('ФИО участника')).toHaveValue('Новое ФИО agent-a')
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')

      fireEvent.click(screen.getByRole('button', { name: 'Изменить участника agent-a2' }))
      const discardDialog = await screen.findByTestId('member-switch-dialog', {}, { timeout: 15_000 })
      fireEvent.click(
        within(discardDialog).getByRole('button', { name: 'Перейти без сохранения' }),
      )
      await waitUntil(() => expect(screen.queryByTestId('member-switch-dialog')).toBeNull())
      expect(screen.getByTestId('member-edit-id')).toHaveTextContent('agent-a2')
      expect(screen.getByLabelText('ФИО участника')).toHaveValue('Иванов Иван Иванович 2')
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')

      fireEvent.click(screen.getByRole('button', { name: 'Изменить участника agent-a' }))
      expect(screen.getByLabelText('ФИО участника')).toHaveValue(originalA)
      expect((await repo.getGroup('group-members'))?.members).toEqual(stored.members)
    },
    REVIEW_TEST_TIMEOUT_MS,
  )

  it(
    'перехватывает SPA-уход с /groups и сохраняет или отбрасывает черновик по явному решению',
    async () => {
      const repo = new LocalRepository(getDatabase())
      await repo.saveGroup(
        makeGroup({ id: 'group-nav', name: 'Начальная', memberIds: ['agent-nav'] }),
      )
      const router = renderRoute('/groups')
      fireEvent.click(await screen.findByLabelText('Открыть группу Начальная', {}, { timeout: 15_000 }))
      expect(screen.getByTestId('group-workspace')).toHaveAttribute(
        'data-group-id',
        'group-nav',
      )

      fireEvent.change(screen.getByLabelText('Имя группы'), {
        target: { value: 'Новое имя' },
      })
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')

      fireEvent.click(screen.getByRole('link', { name: 'Расписания' }))
      const dialog = await screen.findByTestId('navigation-unsaved-dialog', {}, { timeout: 15_000 })
      expect(router.state.location.pathname).toBe('/groups')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Остаться' }))
      await waitUntil(() =>
        expect(screen.queryByTestId('navigation-unsaved-dialog')).toBeNull(),
      )
      expect(router.state.location.pathname).toBe('/groups')
      expect(screen.getByLabelText('Имя группы')).toHaveValue('Новое имя')

      fireEvent.click(screen.getByRole('link', { name: 'Расписания' }))
      const saveDialog = await screen.findByTestId('navigation-unsaved-dialog', {}, { timeout: 15_000 })
      fireEvent.click(
        within(saveDialog).getByRole('button', { name: 'Сохранить и перейти' }),
      )
      await waitUntil(() => expect(router.state.location.pathname).toBe('/schedules'))
      expect((await repo.getGroup('group-nav'))?.name).toBe('Новое имя')
      expect(useEditorStore.getState().groups.dirty).toBe(false)
      const unloadEvent = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(unloadEvent)
      expect(unloadEvent.defaultPrevented).toBe(false)

      fireEvent.click(screen.getByRole('link', { name: 'Группы' }))
      await screen.findByRole('heading', { level: 1, name: 'Группы' }, { timeout: 15_000 })
      fireEvent.change(screen.getByLabelText('Имя группы'), {
        target: { value: 'Изменённое имя' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Применить имя' }))
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      fireEvent.click(screen.getByRole('link', { name: 'Расписания' }))
      const discardDialog = await screen.findByTestId('navigation-unsaved-dialog', {}, { timeout: 15_000 })
      fireEvent.click(
        within(discardDialog).getByRole('button', { name: 'Продолжить без сохранения' }),
      )
      await waitUntil(() => expect(router.state.location.pathname).toBe('/schedules'))
      expect((await repo.getGroup('group-nav'))?.name).toBe('Новое имя')
      expect(useEditorStore.getState().groups.dirty).toBe(false)
      expect(useEditorStore.getState().groups.draft?.name).toBe('Новое имя')
      const discardUnload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(discardUnload)
      expect(discardUnload.defaultPrevented).toBe(false)

      fireEvent.click(screen.getByRole('link', { name: 'Группы' }))
      await screen.findByLabelText('Открыть группу Новое имя', {}, { timeout: 15_000 })
      fireEvent.change(screen.getByLabelText('Название новой группы'), {
        target: { value: 'Новый черновик' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
      expect(screen.getByTestId('group-workspace')).toHaveAttribute(
        'data-group-id',
        expect.any(String),
      )
      fireEvent.click(screen.getByRole('link', { name: 'Расписания' }))
      const newDraftDialog = await screen.findByTestId('navigation-unsaved-dialog', {}, { timeout: 15_000 })
      fireEvent.click(
        within(newDraftDialog).getByRole('button', {
          name: 'Продолжить без сохранения',
        }),
      )
      await waitUntil(() => expect(router.state.location.pathname).toBe('/schedules'))
      expect(useEditorStore.getState().groups.draft).toBeNull()
      const finalUnload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(finalUnload)
      expect(finalUnload.defaultPrevented).toBe(false)
    },
    REVIEW_TEST_TIMEOUT_MS,
  )
})
