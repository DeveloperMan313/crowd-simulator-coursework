import 'fake-indexeddb/auto'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GroupsPage } from '@/routes/groups'
import {
  RUSSIAN_FIRST_NAMES,
  RUSSIAN_PATRONYMICS,
  RUSSIAN_SURNAMES,
} from '@/features/group-editor/group-generator'
import { makeGroup } from '@/test/fixtures'
import { useEditorStore } from '@/state/editorStore'
import { getDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'

// Два интеграционных сценария проходят полный цикл IndexedDB, сохранения и
// повторного монтажа/генерации; под высокой нагрузкой CPU они могут занимать
// около 7 с, поэтому им нужен локальный запас к штатному таймауту.
const INTEGRATION_TEST_TIMEOUT_MS = 20_000

beforeEach(async () => {
  useEditorStore.getState().clearGroupDraft()
  useEditorStore.getState().clearImportConflict()
  await getDatabase().groups.clear()
})

afterEach(async () => {
  cleanup()
  await getDatabase().groups.clear()
})

describe('страница /groups', () => {
  it(
    'создаёт группу, добавляет и правит участника, сохраняет и открывает после повторного входа',
    async () => {
      const first = render(<GroupsPage />)
      expect(screen.getByRole('heading', { level: 1, name: 'Группы' })).toBeInTheDocument()
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-group-id', '')

      fireEvent.change(screen.getByLabelText('Название новой группы'), {
        target: { value: 'Посетители зала' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
      // createGroup/openGroupDraft синхронны и уже применены внутри fireEvent (act).
      expect(screen.getByTestId('group-workspace')).toHaveAttribute(
        'data-group-id',
        expect.any(String),
      )
      const groupId = screen.getByTestId('group-workspace').getAttribute('data-group-id')!
      expect(groupId).toBeTruthy()
      expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-members', '0')

      fireEvent.change(screen.getByLabelText('ФИО нового участника'), {
        target: { value: 'Петрова Анна Сергеевна' },
      })
      fireEvent.change(screen.getByLabelText('Радиус нового участника'), {
        target: { value: '0' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Добавить участника' }))
      expect(screen.getByText('Радиус должен быть положительным конечным числом')).toBeInTheDocument()
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-members', '0')

      fireEvent.change(screen.getByLabelText('Радиус нового участника'), {
        target: { value: '0.4' },
      })
      fireEvent.change(screen.getByLabelText('Скорость нового участника'), {
        target: { value: '0.8' },
      })
      fireEvent.change(screen.getByLabelText('Ускорение нового участника'), {
        target: { value: '2.5' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Добавить участника' }))
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-members', '1')

      const row = screen.getByTestId('member-row')
      const memberId = row.getAttribute('data-member-id')!
      expect(row).toHaveTextContent('Петрова Анна Сергеевна')
      expect(row).toHaveTextContent('0.40')
      expect(row).toHaveTextContent('0.80')
      expect(row).toHaveTextContent('2.50')

      fireEvent.click(screen.getByRole('button', { name: `Изменить участника ${memberId}` }))
      expect(screen.getByTestId('member-edit-id')).toHaveTextContent(memberId)
      fireEvent.change(screen.getByLabelText('ФИО участника'), {
        target: { value: 'Сидорова Мария Петровна' },
      })
      fireEvent.change(screen.getByLabelText('Радиус участника, м'), {
        target: { value: '0.22' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Применить изменения' }))
      expect(screen.queryByTestId('member-edit-form')).toBeNull()
      expect(screen.getByTestId('member-row')).toHaveAttribute('data-member-id', memberId)
      expect(screen.getByTestId('member-row')).toHaveTextContent('Сидорова Мария Петровна')
      expect(screen.getByTestId('member-row')).toHaveTextContent('0.22')

      fireEvent.change(screen.getByLabelText('Имя группы'), {
        target: { value: 'Основная группа' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Применить имя' }))
      expect(screen.getByLabelText('Имя группы')).toHaveValue('Основная группа')

      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitFor(() =>
        expect(screen.getByTestId('group-notice')).toHaveTextContent('сохранена'),
      )
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')
      const stored = await getDatabase().groups.get(groupId)
      expect(stored?.name).toBe('Основная группа')
      expect(stored?.members).toHaveLength(1)
      expect(stored?.members[0]).toMatchObject({
        id: memberId,
        fullName: 'Сидорова Мария Петровна',
        radiusM: 0.22,
        maxSpeedMps: 0.8,
        accelerationMps2: 2.5,
      })

      first.unmount()
      useEditorStore.getState().clearGroupDraft()
      render(<GroupsPage />)
      // Ждём только асинхронную загрузку списка из IndexedDB; без тяжёлого
      // повторного вычисления ролей в findByRole.
      const openButton = await screen.findByLabelText('Открыть группу Основная группа')
      fireEvent.click(openButton)
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-group-id', groupId)
      expect(screen.getByTestId('group-status')).toHaveTextContent('Сохранено')
      expect(screen.getByTestId('member-row')).toHaveTextContent('Сидорова Мария Петровна')
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  )

  it('ищет группы, защищает несохранённые правки и удаляет группу с подтверждением', async () => {
    const repo = new LocalRepository(getDatabase())
    const alpha = makeGroup({ id: 'group-alpha', name: 'Альфа', memberIds: ['a-1'] })
    const beta = makeGroup({ id: 'group-beta', name: 'Бета', memberIds: ['b-1'] })
    await repo.saveGroup(alpha)
    await repo.saveGroup(beta)

    render(<GroupsPage />)
    await screen.findByRole('button', { name: 'Открыть группу Альфа' })
    expect(screen.getByRole('button', { name: 'Открыть группу Бета' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Поиск групп'), { target: { value: 'бет' } })
    expect(screen.getByRole('button', { name: 'Открыть группу Бета' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Открыть группу Альфа' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Поиск групп'), { target: { value: '' } })

    fireEvent.click(screen.getByRole('button', { name: 'Открыть группу Альфа' }))
    await waitFor(() =>
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-group-id', 'group-alpha'),
    )
    fireEvent.change(screen.getByLabelText('Имя группы'), { target: { value: 'Черновик' } })
    fireEvent.click(screen.getByRole('button', { name: 'Применить имя' }))
    expect(screen.getByTestId('group-status')).toHaveTextContent('Не сохранено')

    fireEvent.change(screen.getByLabelText('Название новой группы'), {
      target: { value: 'Третья' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
    expect(screen.getByTestId('unsaved-dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull()
    expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-group-id', 'group-alpha')

    fireEvent.click(screen.getByRole('button', { name: 'Удалить группу' }))
    const deleteDialog = screen.getByTestId('delete-dialog')
    expect(deleteDialog).toHaveTextContent('Несохранённые правки')
    fireEvent.click(within(deleteDialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-group-id', ''))
    expect(await repo.getGroup('group-alpha')).toBeUndefined()
    expect(screen.queryByRole('button', { name: 'Открыть группу Альфа' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Удалить группу Бета' }))
    const betaDialog = screen.getByTestId('delete-dialog')
    fireEvent.click(within(betaDialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Открыть группу Бета' })).toBeNull())
    expect(await repo.getGroup('group-beta')).toBeUndefined()
  })

  it(
    'генерирует участников с управляемым seed и воспроизводит данные в другой группе',
    async () => {
      render(<GroupsPage />)
      fireEvent.change(screen.getByLabelText('Название новой группы'), {
        target: { value: 'Генерация 1' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
      expect(screen.getByTestId('group-workspace')).toHaveAttribute(
        'data-group-id',
        expect.any(String),
      )

      fireEvent.change(screen.getByLabelText('Количество для генерации'), {
        target: { value: '0' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Сгенерировать' }))
      expect(screen.getByRole('alert')).toHaveTextContent('не меньше 1')

      fireEvent.change(screen.getByLabelText('Количество для генерации'), {
        target: { value: '15' },
      })
      fireEvent.change(screen.getByLabelText('Seed генерации'), { target: { value: 'seed-7' } })
      fireEvent.click(screen.getByRole('button', { name: 'Сгенерировать' }))
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-members', '15')
      expect(screen.getByTestId('member-feedback')).toHaveTextContent('15')
      const firstMembers = useEditorStore.getState().groups.draft!.members
      expect(firstMembers).toHaveLength(15)
      expect(new Set(firstMembers.map((member) => member.id)).size).toBe(15)
      for (const member of firstMembers) {
        expect(member.radiusM).toBeGreaterThanOrEqual(0.2)
        expect(member.radiusM).toBeLessThanOrEqual(0.35)
        expect(member.maxSpeedMps).toBeGreaterThanOrEqual(1.0)
        expect(member.maxSpeedMps).toBeLessThanOrEqual(1.8)
        expect(member.accelerationMps2).toBe(1.5)
        const parts = member.fullName.split(' ')
        expect(parts).toHaveLength(3)
        expect(RUSSIAN_SURNAMES).toContain(parts[0])
        expect(RUSSIAN_FIRST_NAMES).toContain(parts[1])
        expect(RUSSIAN_PATRONYMICS).toContain(parts[2])
      }

      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitFor(() => expect(screen.getByTestId('group-notice')).toHaveTextContent('сохранена'))

      fireEvent.change(screen.getByLabelText('Название новой группы'), {
        target: { value: 'Генерация 2' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
      expect(screen.getByLabelText('Имя группы')).toHaveValue('Генерация 2')
      fireEvent.change(screen.getByLabelText('Количество для генерации'), {
        target: { value: '15' },
      })
      fireEvent.change(screen.getByLabelText('Seed генерации'), { target: { value: 'seed-7' } })
      fireEvent.click(screen.getByRole('button', { name: 'Сгенерировать' }))
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-members', '15')
      const secondMembers = useEditorStore.getState().groups.draft!.members
      expect(secondMembers.map((member) => member.fullName)).toEqual(
        firstMembers.map((member) => member.fullName),
      )
      expect(
        secondMembers.map((member) => [
          member.radiusM,
          member.maxSpeedMps,
          member.accelerationMps2,
        ]),
      ).toEqual(
        firstMembers.map((member) => [
          member.radiusM,
          member.maxSpeedMps,
          member.accelerationMps2,
        ]),
      )
      expect(secondMembers.every((member) => !firstMembers.some((first) => first.id === member.id))).toBe(
        true,
      )
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  )

  it('подменяет запись по конфликту импорта через диалог', async () => {
    const repo = new LocalRepository(getDatabase())
    const stored = makeGroup({ id: 'group-conflict', name: 'Сохранённая', memberIds: ['old-1'] })
    await repo.saveGroup(stored)
    const incoming = makeGroup({
      id: 'group-conflict',
      name: 'Из файла',
      memberIds: ['new-2', 'new-1'],
    })
    act(() => {
      useEditorStore.getState().holdImportConflict({
        status: 'conflict',
        kind: 'group',
        id: stored.id,
        existing: stored,
        reason: 'exists',
        document: { kind: 'group', version: 1, data: incoming },
      })
    })

    render(<GroupsPage />)
    const dialog = await screen.findByTestId('import-conflict-dialog')
    expect(dialog).toHaveTextContent('Сохранённая')
    expect(dialog).toHaveTextContent('Из файла')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Заменить' }))
    await waitFor(() =>
      expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-group-id', 'group-conflict'),
    )
    await waitFor(() => expect(screen.queryByTestId('import-conflict-dialog')).toBeNull())
    const storedAfter = await repo.getGroup('group-conflict')
    expect(storedAfter?.name).toBe('Из файла')
    expect(storedAfter?.members.map((member) => member.id)).toEqual(['new-2', 'new-1'])
    expect(useEditorStore.getState().groups.draft?.name).toBe('Из файла')
  })

  it(
    'работает с группой из 10 000 участников без отрисовки всех форм',
    async () => {
      render(<GroupsPage />)
      fireEvent.change(screen.getByLabelText('Название новой группы'), {
        target: { value: 'Большая группа' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Создать группу' }))
      await waitFor(() =>
        expect(screen.getByTestId('group-workspace')).toHaveAttribute(
          'data-group-id',
          expect.any(String),
        ),
      )
      const groupId = screen.getByTestId('group-workspace').getAttribute('data-group-id')!

      fireEvent.change(screen.getByLabelText('Количество для генерации'), {
        target: { value: '10000' },
      })
      fireEvent.change(screen.getByLabelText('Seed генерации'), { target: { value: 'big-1' } })
      fireEvent.click(screen.getByRole('button', { name: 'Сгенерировать' }))
      await waitFor(
        () =>
          expect(screen.getByTestId('group-workspace')).toHaveAttribute('data-members', '10000'),
        { timeout: 15000 },
      )
      expect(screen.getAllByTestId('member-row')).toHaveLength(25)
      expect(screen.getByTestId('members-count')).toHaveTextContent('Всего: 10000')
      expect(screen.getByTestId('member-page')).toHaveTextContent('из 400')
      expect(document.querySelectorAll('form').length).toBeLessThan(10)
      expect(document.querySelectorAll('input').length).toBeLessThan(50)

      const membersBefore = useEditorStore.getState().groups.draft!.members
      const targetMember = membersBefore[membersBefore.length - 1]!
      fireEvent.change(screen.getByLabelText('Поиск участников'), {
        target: { value: targetMember.id },
      })
      await waitFor(() => expect(screen.getAllByTestId('member-row')).toHaveLength(1))
      expect(screen.getByTestId('member-row')).toHaveAttribute('data-member-id', targetMember.id)

      fireEvent.click(screen.getByRole('button', { name: `Изменить участника ${targetMember.id}` }))
      fireEvent.change(screen.getByLabelText('ФИО участника'), {
        target: { value: 'Последний Участник Тестовый' },
      })
      fireEvent.change(screen.getByLabelText('Ускорение участника, м/с²'), {
        target: { value: '1.9' },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Применить изменения' }))
      await waitFor(() => expect(screen.queryByTestId('member-edit-form')).toBeNull())
      const afterEdit = useEditorStore.getState().groups.draft!.members
      expect(afterEdit[9999]?.id).toBe(targetMember.id)
      expect(afterEdit[9999]?.fullName).toBe('Последний Участник Тестовый')
      expect(afterEdit[9999]?.accelerationMps2).toBe(1.9)

      fireEvent.change(screen.getByLabelText('Поиск участников'), { target: { value: '' } })
      await waitFor(() => expect(screen.getAllByTestId('member-row')).toHaveLength(25))
      fireEvent.change(screen.getByLabelText('Номер страницы'), { target: { value: '400' } })
      await waitFor(() =>
        expect(screen.getAllByTestId('member-row')[0]).toHaveAttribute(
          'data-member-id',
          afterEdit[9975]!.id,
        ),
      )

      fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
      await waitFor(() => expect(screen.getByTestId('group-notice')).toHaveTextContent('сохранена'), {
        timeout: 15000,
      })
      const stored = await getDatabase().groups.get(groupId)
      expect(stored?.members).toHaveLength(10000)
      expect(stored?.members[9975]?.id).toBe(afterEdit[9975]?.id)
      expect(stored?.members[9999]).toMatchObject({
        id: targetMember.id,
        fullName: 'Последний Участник Тестовый',
        accelerationMps2: 1.9,
      })
      expect(new Set(stored?.members.map((member) => member.id)).size).toBe(10000)
    },
    30000,
  )
})
