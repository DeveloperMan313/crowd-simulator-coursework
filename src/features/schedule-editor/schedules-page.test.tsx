import 'fake-indexeddb/auto'
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SchedulesPage } from '@/routes/schedules'
import { createScheduleDocument } from '@/models/documents'
import {
  GROUP_ID,
  MAP_ID,
  ROOM_POINT_ID,
  SCHEDULE_ID,
  START_POINT_ID,
  makeGroup,
  makeMap,
  makeSchedule,
} from '@/test/fixtures'
import { useEditorStore } from '@/state/editorStore'
import { getDatabase } from '@/storage/db'
import { LocalRepository } from '@/storage/repository'

configure({ asyncUtilTimeout: 8000 })

beforeEach(async () => {
  useEditorStore.getState().clearScheduleDraft()
  useEditorStore.getState().clearImportConflict()
  await getDatabase().maps.clear()
  await getDatabase().groups.clear()
  await getDatabase().schedules.clear()
})

afterEach(async () => {
  cleanup()
  await getDatabase().maps.clear()
  await getDatabase().groups.clear()
  await getDatabase().schedules.clear()
})

function field(label: string): HTMLInputElement | HTMLSelectElement {
  return screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement
}

function selectOptions(label: string): HTMLOptionElement[] {
  return Array.from((screen.getByLabelText(label) as HTMLSelectElement).options)
}

describe('страница /schedules', () => {
  it('создаёт расписание, привязывает группу по ID, строит плитки дней и сохраняет', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(
      makeGroup({ id: GROUP_ID, name: 'Посетители', memberIds: ['a-1', 'a-2', 'a-3'] }),
    )
    await repo.saveGroup(
      makeGroup({ id: 'group-other', name: 'Другая', memberIds: ['b-1'] }),
    )

    const first = render(<SchedulesPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'Расписания' })).toBeInTheDocument()
    expect(screen.getByTestId('schedule-workspace')).toHaveAttribute('data-schedule-id', '')
    await waitFor(() =>
      expect(
        selectOptions('Карта нового расписания').some(
          (option) => option.value === MAP_ID,
        ),
      ).toBe(true),
    )
    await waitFor(() =>
      expect(screen.getAllByTestId('schedule-group-item')).toHaveLength(2),
    )

    fireEvent.change(field('Название нового расписания'), {
      target: { value: 'Утро' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать расписание' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        expect.any(String),
      ),
    )
    const scheduleId = screen
      .getByTestId('schedule-workspace')
      .getAttribute('data-schedule-id')!
    expect(screen.getByTestId('schedule-status')).toHaveTextContent('Не сохранено')
    expect(field('Начало эксперимента').value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    expect(field('Конец эксперимента').value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)

    fireEvent.change(field('Начало эксперимента'), {
      target: { value: '2026-05-01T08:00' },
    })
    expect(field('Конец эксперимента')).toHaveValue('2026-05-02T08:00')
    fireEvent.change(field('Конец эксперимента'), {
      target: { value: '2026-05-03T12:00' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить период' }))
    expect(field('Начало эксперимента')).toHaveValue('2026-05-01T08:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-05-03T12:00')

    fireEvent.change(field('Поиск групп'), { target: { value: 'посет' } })
    expect(screen.getByTestId('schedule-group-item')).toHaveAttribute('data-group-id', GROUP_ID)
    expect(screen.queryByText('Другая')).toBeNull()
    fireEvent.click(
      screen.getByRole('button', { name: 'Привязать группу Посетители (group-1)' }),
    )
    await waitFor(() => expect(screen.getByTestId('group-binding')).toBeInTheDocument())
    expect(screen.getByTestId('active-members-preview')).toHaveTextContent(
      'Активны первые 3 из 3',
    )

    fireEvent.change(field('Стартовая точка группы Посетители (group-1)'), {
      target: { value: START_POINT_ID },
    })
    fireEvent.change(field('Число активных участников Посетители (group-1)'), {
      target: { value: '1' },
    })
    expect(screen.getByTestId('active-members-preview')).toHaveTextContent(
      'Активны первые 1 из 3',
    )
    fireEvent.change(field('Число активных участников Посетители (group-1)'), {
      target: { value: '3' },
    })
    const storedGroup = await repo.getGroup(GROUP_ID)
    expect(storedGroup?.members).toHaveLength(3)

    fireEvent.click(screen.getByRole('button', { name: 'Добавить запись' }))
    await waitFor(() => expect(screen.getAllByTestId('schedule-record')).toHaveLength(1))
    const recordId = screen
      .getAllByTestId('schedule-record')[0]!
      .getAttribute('data-record-id')!
    fireEvent.change(field(`Точка назначения ${recordId}`), {
      target: { value: ROOM_POINT_ID },
    })
    fireEvent.change(field(`Начало интервала ${recordId}`), {
      target: { value: '23:30' },
    })
    fireEvent.change(field(`Конец интервала ${recordId}`), {
      target: { value: '01:00' },
    })
    expect(screen.getByTestId('cross-midnight-note')).toHaveTextContent('полночь')
    const mayFirstTile = document.querySelector(
      '[data-testid="day-tile"][data-date="2026-05-01"]',
    )
    expect(mayFirstTile).not.toBeNull()
    expect(mayFirstTile).toHaveTextContent('23:30–01:00 (+1 день)')
    expect(mayFirstTile).toHaveTextContent('Посетители')
    expect(mayFirstTile).toHaveTextContent('Зал')

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('сохранено'),
    )
    expect(screen.getByTestId('schedule-status')).toHaveTextContent('Сохранено')
    const stored = await getDatabase().schedules.get(scheduleId)
    expect(stored?.experiment).toEqual({
      start: '2026-05-01T08:00',
      end: '2026-05-03T12:00',
    })
    expect(stored?.groupBindings[0]).toMatchObject({
      groupId: GROUP_ID,
      startPointId: START_POINT_ID,
      count: 3,
    })
    expect(stored?.records).toHaveLength(1)
    expect(stored?.records[0]).toMatchObject({
      id: recordId,
      destinationPointId: ROOM_POINT_ID,
      interval: { start: '23:30', end: '01:00' },
    })
    expect((await repo.getGroup(GROUP_ID))?.members).toHaveLength(3)

    first.unmount()
    useEditorStore.getState().clearScheduleDraft()
    render(<SchedulesPage />)
    const openButton = await screen.findByRole('button', { name: 'Открыть' })
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === scheduleId,
        ),
      ).toBe(true),
    )
    fireEvent.change(field('Сохранённые расписания'), {
      target: { value: scheduleId },
    })
    fireEvent.click(openButton)
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        scheduleId,
      ),
    )
    expect(screen.getByTestId('schedule-status')).toHaveTextContent('Сохранено')
    expect(screen.getAllByTestId('schedule-record')).toHaveLength(1)
  }, 30000)

  it('при смене карты предлагает перезапись и копию, очищает точки и блокирует сохранение до перепривязки', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveMap(makeMap({ id: 'map-2' }))
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(makeSchedule({ id: SCHEDULE_ID, name: 'Исходное' }))

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === SCHEDULE_ID,
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        SCHEDULE_ID,
      ),
    )

    fireEvent.change(field('Карта расписания'), { target: { value: 'map-2' } })
    const mapDialog = screen.getByTestId('map-change-dialog')
    expect(mapDialog).toBeInTheDocument()
    expect(screen.getByTestId('schedules-background')).toHaveAttribute('inert')
    expect(screen.getByTestId('schedules-background')).toHaveAttribute(
      'aria-hidden',
      'true',
    )
    expect(mapDialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(mapDialog.contains(document.activeElement)).toBe(true)
    fireEvent.click(within(mapDialog).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByTestId('map-change-dialog')).toBeNull()
    expect(screen.getByTestId('schedules-background')).not.toHaveAttribute('inert')
    expect(field('Карта расписания')).toHaveValue(MAP_ID)
    expect(field('Точка назначения record-1')).toHaveValue(ROOM_POINT_ID)

    fireEvent.change(field('Карта расписания'), { target: { value: 'map-2' } })
    fireEvent.click(
      within(screen.getByTestId('map-change-dialog')).getByRole('button', {
        name: 'Перезаписать расписание',
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute('data-map-id', 'map-2'),
    )
    expect(field('Стартовая точка группы Посетители (group-1)')).toHaveValue('')
    expect(field('Точка назначения record-1')).toHaveValue('')
    expect(screen.getByTestId('schedule-workspace')).toHaveAttribute('data-can-save', 'false')
    expect(screen.getAllByTestId('schedule-diagnostic').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('заблокировано'),
    )
    const unchanged = await getDatabase().schedules.get(SCHEDULE_ID)
    expect(unchanged?.mapId).toBe(MAP_ID)
    expect(unchanged?.records[0]?.destinationPointId).toBe(ROOM_POINT_ID)
    expect(unchanged?.groupBindings[0]?.startPointId).toBe(START_POINT_ID)

    fireEvent.change(field('Стартовая точка группы Посетители (group-1)'), {
      target: { value: START_POINT_ID },
    })
    fireEvent.change(field('Точка назначения record-1'), {
      target: { value: ROOM_POINT_ID },
    })
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute('data-can-save', 'true'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('сохранено'),
    )
    expect((await getDatabase().schedules.get(SCHEDULE_ID))?.mapId).toBe('map-2')

    // Копия создаёт новый ID и не меняет сохранённый оригинал.
    await repo.saveSchedule(makeSchedule({ id: 'schedule-copy-src', name: 'Копируемое' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Обновить список' }))
    })
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-copy-src',
        ),
      ).toBe(true),
    )
    fireEvent.change(field('Сохранённые расписания'), {
      target: { value: 'schedule-copy-src' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-copy-src',
      ),
    )
    fireEvent.change(field('Карта расписания'), { target: { value: 'map-2' } })
    fireEvent.click(
      within(screen.getByTestId('map-change-dialog')).getByRole('button', {
        name: 'Создать копию',
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-map-id',
        'map-2',
      ),
    )
    const copyId = screen
      .getByTestId('schedule-workspace')
      .getAttribute('data-schedule-id')!
    expect(copyId).not.toBe('schedule-copy-src')
    expect(screen.getByTestId('schedule-status')).toHaveTextContent('Не сохранено')
    expect(field('Точка назначения record-1')).toHaveValue('')
    expect(screen.getByTestId('schedule-workspace')).toHaveAttribute('data-can-save', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('заблокировано'),
    )
    expect((await getDatabase().schedules.get('schedule-copy-src'))?.mapId).toBe(MAP_ID)
    expect(await getDatabase().schedules.get(copyId)).toBeUndefined()
  }, 30000)

  it('проверяет конфликты через полночь в периоде, все правила и безопасный фильтр', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup({ memberCount: 3 }))
    await repo.saveSchedule(
      makeSchedule({
        id: 'schedule-rules',
        name: 'Правила',
        experiment: {
          start: '2026-05-01T08:00',
          end: '2026-05-03T12:00',
        },
        records: [],
      }),
    )

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-rules',
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-rules',
      ),
    )

    fireEvent.click(screen.getByRole('button', { name: 'Добавить запись' }))
    await waitFor(() => expect(screen.getAllByTestId('schedule-record')).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Добавить запись' }))
    await waitFor(() => expect(screen.getAllByTestId('schedule-record')).toHaveLength(2))
    const [firstRecord, secondRecord] = screen.getAllByTestId('schedule-record')
    const firstId = firstRecord!.getAttribute('data-record-id')!
    const secondId = secondRecord!.getAttribute('data-record-id')!

    fireEvent.change(field(`Точка назначения ${firstId}`), {
      target: { value: ROOM_POINT_ID },
    })
    fireEvent.change(field(`Начало интервала ${firstId}`), {
      target: { value: '23:30' },
    })
    fireEvent.change(field(`Конец интервала ${firstId}`), {
      target: { value: '01:00' },
    })
    fireEvent.change(field(`Точка назначения ${secondId}`), {
      target: { value: ROOM_POINT_ID },
    })
    fireEvent.change(field(`Начало интервала ${secondId}`), {
      target: { value: '00:30' },
    })
    fireEvent.change(field(`Конец интервала ${secondId}`), {
      target: { value: '02:00' },
    })
    fireEvent.change(field(`Дата записи ${secondId}`), {
      target: { value: '2026-05-02' },
    })

    await waitFor(() =>
      expect(
        screen
          .getAllByTestId('schedule-diagnostic')
          .some((item) => item.getAttribute('data-code') === 'INTERVAL_CONFLICT'),
      ).toBe(true),
    )
    expect(
      document.querySelector('[data-testid="day-tile"][data-date="2026-05-02"]'),
    ).toHaveTextContent('00:30–02:00')

    fireEvent.change(field('Конец эксперимента'), {
      target: { value: '2026-05-01T20:00' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить период' }))
    await waitFor(() =>
      expect(
        screen
          .queryAllByTestId('schedule-diagnostic')
          .some((item) => item.getAttribute('data-code') === 'INTERVAL_CONFLICT'),
      ).toBe(false),
    )

    fireEvent.change(field('Конец эксперимента'), {
      target: { value: '2026-05-03T12:00' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить период' }))
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId('schedule-diagnostic')
          .some((item) => item.getAttribute('data-code') === 'INTERVAL_CONFLICT'),
      ).toBe(true),
    )

    const firstCard = screen
      .getAllByTestId('schedule-record')
      .find((card) => card.getAttribute('data-record-id') === firstId)!
    fireEvent.change(within(firstCard).getByLabelText(`Тип правила ${firstId}`), {
      target: { value: 'daily' },
    })
    await waitFor(() =>
      expect(
        document.querySelectorAll(
          `[data-testid="day-occurrence"][data-record-id="${firstId}"]`,
        ).length,
      ).toBeGreaterThanOrEqual(2),
    )

    fireEvent.change(within(firstCard).getByLabelText(`Тип правила ${firstId}`), {
      target: { value: 'weekdays' },
    })
    expect(screen.getByLabelText(`День недели Пт записи ${firstId}`)).toBeChecked()
    fireEvent.click(screen.getByLabelText(`День недели Пт записи ${firstId}`))
    expect(screen.getByLabelText(`День недели Пт записи ${firstId}`)).not.toBeChecked()

    fireEvent.change(within(firstCard).getByLabelText(`Тип правила ${firstId}`), {
      target: { value: 'dateRange' },
    })
    fireEvent.change(screen.getByLabelText(`Конец диапазона ${firstId}`), {
      target: { value: '2026-05-02' },
    })
    await waitFor(() =>
      expect(
        document.querySelectorAll(
          `[data-testid="day-occurrence"][data-record-id="${firstId}"]`,
        ).length,
      ).toBe(2),
    )

    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    fireEvent.change(within(firstCard).getByLabelText(`Тип правила ${firstId}`), {
      target: { value: 'filter' },
    })
    const filterInput = screen.getByLabelText(`Выражение фильтра ${firstId}`)
    expect(filterInput).toHaveValue('weekday <= 5 && day % 2 == 0')
    fireEvent.change(filterInput, {
      target: { value: 'window.alert(1)' },
    })
    expect(screen.getByTestId('filter-expression-error')).toBeInTheDocument()
    expect(screen.getAllByTestId('schedule-issue').length).toBeGreaterThan(0)
    expect(alertSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('заблокировано'),
    )
    expect((await repo.getSchedule('schedule-rules'))?.records).toHaveLength(0)

    fireEvent.change(filterInput, {
      target: { value: 'weekday <= 5 && day % 2 == 0' },
    })
    expect(screen.queryByTestId('filter-expression-error')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('сохранено'),
    )
    const stored = await repo.getSchedule('schedule-rules')
    expect(stored?.records).toHaveLength(2)
    expect(stored?.records[0]?.rule).toEqual({
      kind: 'filter',
      expression: 'weekday <= 5 && day % 2 == 0',
    })
    alertSpy.mockRestore()
  }, 30000)

  it('показывает отсутствующую точку, блокирует сохранение и даёт исправить ссылку', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(
      makeSchedule({
        id: 'schedule-missing-point',
        destinationPointId: 'missing-room',
      }),
    )

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-missing-point',
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId('schedule-diagnostic')
          .some(
            (item) =>
              item.getAttribute('data-code') === 'MISSING_DESTINATION_POINT',
          ),
      ).toBe(true),
    )
    expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
      'data-can-save',
      'false',
    )
    expect(field('Точка назначения record-1')).toHaveValue('missing-room')

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('заблокировано'),
    )
    expect(
      (await repo.getSchedule('schedule-missing-point'))?.records[0]
        ?.destinationPointId,
    ).toBe('missing-room')

    fireEvent.change(field('Точка назначения record-1'), {
      target: { value: ROOM_POINT_ID },
    })
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-can-save',
        'true',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('сохранено'),
    )
    expect(
      (await repo.getSchedule('schedule-missing-point'))?.records[0]
        ?.destinationPointId,
    ).toBe(ROOM_POINT_ID)
  }, 30000)

  it('даёт исправить отсутствующую группу по ID без подмены по имени', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup({ id: GROUP_ID, name: 'Посетители' }))
    await repo.saveGroup(
      makeGroup({ id: 'group-same-name', name: 'Посетители', memberIds: ['other-1'] }),
    )
    await repo.saveSchedule(
      makeSchedule({
        id: 'schedule-missing-group',
        groupId: 'missing-group',
        records: [
          {
            id: 'record-1',
            groupId: 'missing-group',
            destinationPointId: ROOM_POINT_ID,
            interval: { start: '09:00', end: '10:00' },
            rule: { kind: 'daily' },
          },
        ],
      }),
    )

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-missing-group',
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('missing-group-binding')).toHaveTextContent(
        'missing-group',
      ),
    )
    expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
      'data-can-save',
      'false',
    )
    expect(
      screen
        .getAllByTestId('schedule-diagnostic')
        .some((item) => item.getAttribute('data-code') === 'MISSING_GROUP'),
    ).toBe(true)
    expect(useEditorStore.getState().schedules.draft?.groupBindings[0]?.groupId).toBe(
      'missing-group',
    )

    const relinkSelect = screen.getByLabelText('Новая группа для missing-group')
    expect(
      Array.from((relinkSelect as HTMLSelectElement).options).map(
        (option) => option.value,
      ),
    ).toEqual(expect.arrayContaining([GROUP_ID, 'group-same-name']))
    fireEvent.change(relinkSelect, { target: { value: GROUP_ID } })
    await waitFor(() => expect(screen.queryByTestId('missing-group-binding')).toBeNull())
    expect(screen.getByTestId('group-binding')).toHaveAttribute(
      'data-group-id',
      GROUP_ID,
    )
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-can-save',
        'true',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('сохранено'),
    )
    const stored = await repo.getSchedule('schedule-missing-group')
    expect(stored?.groupBindings[0]?.groupId).toBe(GROUP_ID)
    expect(stored?.records[0]?.groupId).toBe(GROUP_ID)
  }, 30000)

  it('защищает несохранённые правки, не переносит устаревшие формы после импорта с тем же ID и подменяет запись', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    const stored = makeSchedule({ id: 'schedule-conflict', name: 'Сохранённая' })
    await repo.saveSchedule(stored)
    const incoming = makeSchedule({
      id: 'schedule-conflict',
      name: 'Из файла',
      experiment: {
        start: '2026-06-01T09:00',
        end: '2026-06-03T10:30',
      },
      records: [
        {
          id: 'record-imported',
          groupId: GROUP_ID,
          destinationPointId: ROOM_POINT_ID,
          interval: { start: '10:15', end: '11:45' },
          rule: { kind: 'daily' },
        },
      ],
    })

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-conflict',
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-conflict',
      ),
    )
    // Пользователь изменил поля, не импортируя их через отдельную кнопку.
    fireEvent.change(field('Имя расписания'), { target: { value: 'Локальное имя' } })
    fireEvent.change(field('Начало эксперимента'), {
      target: { value: '2026-05-09T07:00' },
    })
    fireEvent.change(field('Конец эксперимента'), {
      target: { value: '2026-05-10T07:00' },
    })

    act(() => {
      useEditorStore.getState().holdImportConflict({
        status: 'conflict',
        kind: 'schedule',
        id: stored.id,
        existing: stored,
        reason: 'exists',
        document: createScheduleDocument(incoming),
      })
    })
    const dialog = await screen.findByTestId('import-conflict-dialog')
    expect(dialog).toHaveTextContent('Сохранённая')
    expect(dialog).toHaveTextContent('Из файла')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Заменить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-conflict',
      ),
    )
    await waitFor(() => expect(screen.queryByTestId('import-conflict-dialog')).toBeNull())
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('импортировано'),
    )
    expect((await repo.getSchedule('schedule-conflict'))?.name).toBe('Из файла')
    expect(useEditorStore.getState().schedules.draft?.name).toBe('Из файла')
    expect(field('Имя расписания')).toHaveValue('Из файла')
    expect(field('Начало эксперимента')).toHaveValue('2026-06-01T09:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-06-03T10:30')
    expect(field('Начало интервала record-imported')).toHaveValue('10:15')
    expect(field('Конец интервала record-imported')).toHaveValue('11:45')

    fireEvent.change(field('Имя расписания'), { target: { value: 'Черновик' } })
    expect(screen.getByTestId('schedule-status')).toHaveTextContent('Не сохранено')
    fireEvent.change(field('Название нового расписания'), { target: { value: 'Новое' } })
    fireEvent.click(screen.getByRole('button', { name: 'Создать расписание' }))
    expect(screen.getByTestId('unsaved-dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByTestId('unsaved-dialog')).toBeNull()
    expect(useEditorStore.getState().schedules.draft?.name).toBe('Черновик')
  }, 30000)

  it('подставляет период по конечным записям, сохраняет ручные правки и пересчитывает явно', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup({ memberCount: 3 }))

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Карта нового расписания').some(
          (option) => option.value === MAP_ID,
        ),
      ).toBe(true),
    )
    fireEvent.change(field('Название нового расписания'), {
      target: { value: 'Автопериод' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать расписание' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        expect.any(String),
      ),
    )
    const defaultStart = field('Начало эксперимента').value
    const defaultEnd = field('Конец эксперимента').value
    expect(defaultStart).not.toBe('')
    expect(defaultEnd).not.toBe('')

    // Для пустого набора явный расчёт оставляет разумный текущий диапазон.
    fireEvent.click(screen.getByRole('button', { name: 'По расписанию' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-period-status')).toHaveTextContent(
        'Период не изменён',
      ),
    )
    expect(field('Начало эксперимента')).toHaveValue(defaultStart)
    expect(field('Конец эксперимента')).toHaveValue(defaultEnd)

    fireEvent.click(
      screen.getByRole('button', { name: 'Привязать группу Посетители (group-1)' }),
    )
    await waitFor(() => expect(screen.getByTestId('group-binding')).toBeInTheDocument())
    fireEvent.change(field('Стартовая точка группы Посетители (group-1)'), {
      target: { value: START_POINT_ID },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Добавить запись' }))
    await waitFor(() => expect(screen.getAllByTestId('schedule-record')).toHaveLength(1))
    const firstId = screen
      .getAllByTestId('schedule-record')[0]!
      .getAttribute('data-record-id')!
    fireEvent.change(field(`Точка назначения ${firstId}`), {
      target: { value: ROOM_POINT_ID },
    })
    fireEvent.change(field(`Дата записи ${firstId}`), {
      target: { value: '2026-05-01' },
    })
    await waitFor(() => {
      expect(field('Начало эксперимента')).toHaveValue('2026-05-01T09:00')
      expect(field('Конец эксперимента')).toHaveValue('2026-05-01T10:00')
    })

    fireEvent.change(field(`Начало интервала ${firstId}`), {
      target: { value: '23:30' },
    })
    fireEvent.change(field(`Конец интервала ${firstId}`), {
      target: { value: '01:00' },
    })
    await waitFor(() => {
      expect(field('Начало эксперимента')).toHaveValue('2026-05-01T23:30')
      expect(field('Конец эксперимента')).toHaveValue('2026-05-02T01:00')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Добавить запись' }))
    await waitFor(() => expect(screen.getAllByTestId('schedule-record')).toHaveLength(2))
    const secondId = screen
      .getAllByTestId('schedule-record')[1]!
      .getAttribute('data-record-id')!
    fireEvent.change(field(`Точка назначения ${secondId}`), {
      target: { value: ROOM_POINT_ID },
    })
    fireEvent.change(field(`Тип правила ${secondId}`), {
      target: { value: 'dateRange' },
    })
    fireEvent.change(field(`Начало диапазона ${secondId}`), {
      target: { value: '2026-05-03' },
    })
    fireEvent.change(field(`Конец диапазона ${secondId}`), {
      target: { value: '2026-05-05' },
    })
    await waitFor(() => {
      expect(field('Начало эксперимента')).toHaveValue('2026-05-01T23:30')
      expect(field('Конец эксперимента')).toHaveValue('2026-05-05T10:00')
    })

    // Ручная правка периода запрещает автоматическую перезапись.
    fireEvent.change(field('Начало эксперимента'), {
      target: { value: '2026-06-01T08:00' },
    })
    fireEvent.change(field('Конец эксперимента'), {
      target: { value: '2026-06-02T08:00' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить период' }))
    expect(field('Начало эксперимента')).toHaveValue('2026-06-01T08:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-06-02T08:00')

    fireEvent.click(screen.getByRole('button', { name: 'Добавить запись' }))
    await waitFor(() => expect(screen.getAllByTestId('schedule-record')).toHaveLength(3))
    const thirdId = screen
      .getAllByTestId('schedule-record')[2]!
      .getAttribute('data-record-id')!
    fireEvent.change(field(`Точка назначения ${thirdId}`), {
      target: { value: ROOM_POINT_ID },
    })
    fireEvent.change(field(`Дата записи ${thirdId}`), {
      target: { value: '2026-04-01' },
    })
    fireEvent.change(field(`Начало интервала ${thirdId}`), {
      target: { value: '07:00' },
    })
    fireEvent.change(field(`Конец интервала ${thirdId}`), {
      target: { value: '08:00' },
    })
    expect(field('Начало эксперимента')).toHaveValue('2026-06-01T08:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-06-02T08:00')
    expect(screen.getAllByTestId('schedule-record')).toHaveLength(3)

    fireEvent.click(screen.getByRole('button', { name: 'По расписанию' }))
    await waitFor(() => {
      expect(field('Начало эксперимента')).toHaveValue('2026-04-01T07:00')
      expect(field('Конец эксперимента')).toHaveValue('2026-05-05T10:00')
    })
    expect(screen.getAllByTestId('schedule-record')).toHaveLength(3)

    // Появление открытого правила не затирает текущий диапазон.
    const thirdRecord = screen
      .getAllByTestId('schedule-record')
      .find((card) => card.getAttribute('data-record-id') === thirdId)!
    fireEvent.change(within(thirdRecord).getByLabelText(`Тип правила ${thirdId}`), {
      target: { value: 'daily' },
    })
    expect(field('Начало эксперимента')).toHaveValue('2026-04-01T07:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-05-05T10:00')
    fireEvent.click(screen.getByRole('button', { name: 'По расписанию' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-period-status')).toHaveTextContent(
        'Период не изменён',
      ),
    )
    expect(field('Начало эксперимента')).toHaveValue('2026-04-01T07:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-05-05T10:00')
    expect(screen.getAllByTestId('schedule-record')).toHaveLength(3)
    expect(useEditorStore.getState().schedules.draft?.records).toHaveLength(3)
  }, 60000)

  it('не затирает период загруженного расписания и пересчитывает его только по действию «По расписанию»', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(
      makeSchedule({
        id: 'schedule-loaded-period',
        name: 'Загруженное',
        experiment: {
          start: '2026-07-10T08:00',
          end: '2026-07-12T18:00',
        },
        records: [
          {
            id: 'record-1',
            groupId: GROUP_ID,
            destinationPointId: ROOM_POINT_ID,
            interval: { start: '09:00', end: '10:00' },
            rule: { kind: 'date', date: '2026-05-01' },
          },
        ],
      }),
    )

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-loaded-period',
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-loaded-period',
      ),
    )
    expect(field('Начало эксперимента')).toHaveValue('2026-07-10T08:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-07-12T18:00')

    fireEvent.click(screen.getByRole('button', { name: 'Добавить запись' }))
    await waitFor(() => expect(screen.getAllByTestId('schedule-record')).toHaveLength(2))
    const secondId = screen
      .getAllByTestId('schedule-record')[1]!
      .getAttribute('data-record-id')!
    fireEvent.change(field(`Точка назначения ${secondId}`), {
      target: { value: ROOM_POINT_ID },
    })
    fireEvent.change(field(`Дата записи ${secondId}`), {
      target: { value: '2026-04-01' },
    })
    expect(field('Начало эксперимента')).toHaveValue('2026-07-10T08:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-07-12T18:00')
    expect(useEditorStore.getState().schedules.draft?.records).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'По расписанию' }))
    await waitFor(() => {
      expect(field('Начало эксперимента')).toHaveValue('2026-04-01T09:00')
      expect(field('Конец эксперимента')).toHaveValue('2026-05-01T10:00')
    })
    expect(useEditorStore.getState().schedules.draft?.records).toHaveLength(2)
  }, 30000)

  it('учитывает границы календаря при автоподстановке периода', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Карта нового расписания').some(
          (option) => option.value === MAP_ID,
        ),
      ).toBe(true),
    )
    fireEvent.change(field('Название нового расписания'), {
      target: { value: 'Границы календаря' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать расписание' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        expect.any(String),
      ),
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Привязать группу Посетители (group-1)' }),
    )
    await waitFor(() => expect(screen.getByTestId('group-binding')).toBeInTheDocument())
    fireEvent.change(field('Стартовая точка группы Посетители (group-1)'), {
      target: { value: START_POINT_ID },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Добавить запись' }))
    await waitFor(() => expect(screen.getAllByTestId('schedule-record')).toHaveLength(1))
    const recordId = screen
      .getAllByTestId('schedule-record')[0]!
      .getAttribute('data-record-id')!
    fireEvent.change(field(`Точка назначения ${recordId}`), {
      target: { value: ROOM_POINT_ID },
    })
    fireEvent.change(field(`Дата записи ${recordId}`), {
      target: { value: '9999-12-31' },
    })
    fireEvent.change(field(`Начало интервала ${recordId}`), {
      target: { value: '23:30' },
    })
    fireEvent.change(field(`Конец интервала ${recordId}`), {
      target: { value: '01:00' },
    })
    await waitFor(() =>
      expect(screen.getByTestId('schedule-period-suggestion')).toHaveTextContent(
        'границы календаря',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'По расписанию' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-period-status')).toHaveTextContent(
        'Период не изменён',
      ),
    )
    expect(field('Начало эксперимента').value).not.toMatch(/\+010000/)

    fireEvent.change(field(`Начало интервала ${recordId}`), {
      target: { value: '09:00' },
    })
    fireEvent.change(field(`Конец интервала ${recordId}`), {
      target: { value: '10:00' },
    })
    await waitFor(() => {
      expect(field('Начало эксперимента')).toHaveValue('9999-12-31T09:00')
      expect(field('Конец эксперимента')).toHaveValue('9999-12-31T10:00')
    })
  }, 30000)

  it('открывает дни после 31-го через страницы и переход к дате без рендера всего периода', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(
      makeSchedule({
        id: 'schedule-long-calendar',
        name: 'Длинный период',
        experiment: {
          start: '2026-01-01T00:00',
          end: '2026-02-10T00:00',
        },
        records: [
          {
            id: 'record-late',
            groupId: GROUP_ID,
            destinationPointId: ROOM_POINT_ID,
            interval: { start: '09:00', end: '10:00' },
            rule: { kind: 'date', date: '2026-02-05' },
          },
        ],
      }),
    )

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-long-calendar',
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-long-calendar',
      ),
    )
    await waitFor(() =>
      expect(screen.getByTestId('day-tiles-truncated')).toHaveTextContent(
        'Страница 2 из 2',
      ),
    )
    expect(
      document.querySelector(
        '[data-testid="day-tile"][data-date="2026-02-05"]',
      ),
    ).not.toBeNull()
    expect(screen.getAllByTestId('day-tile').length).toBeLessThanOrEqual(31)

    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-testid="day-tile"][data-date="2026-01-01"]',
        ),
      ).not.toBeNull(),
    )
    expect(
      document.querySelector(
        '[data-testid="day-tile"][data-date="2026-02-05"]',
      ),
    ).toBeNull()
    expect(screen.getAllByTestId('day-tile')).toHaveLength(31)

    fireEvent.click(screen.getByRole('button', { name: 'Вперёд' }))
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-testid="day-tile"][data-date="2026-02-05"]',
        ),
      ).not.toBeNull(),
    )
    expect(screen.getAllByTestId('day-tile')).toHaveLength(10)

    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    fireEvent.change(field('Дата перехода'), {
      target: { value: '2026-02-05' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Перейти к дате' }))
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-testid="day-tile"][data-date="2026-02-05"]',
        ),
      ).not.toBeNull(),
    )
    expect(screen.getByTestId('day-tiles-page')).toHaveTextContent(
      'Страница 2 из 2',
    )

    fireEvent.change(field('Дата перехода'), {
      target: { value: '2027-01-01' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Перейти к дате' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Дата вне периода запуска')

    fireEvent.change(field('Страница плиток дней'), {
      target: { value: '1' },
    })
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-testid="day-tile"][data-date="2026-01-01"]',
        ),
      ).not.toBeNull(),
    )
  }, 30000)

  it('показывает и позволяет редактировать даты года 0000 в текстовых полях', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(
      makeSchedule({
        id: 'schedule-year-zero',
        name: 'Год 0000',
        experiment: {
          start: '0000-02-28T00:00',
          end: '0000-03-01T00:00',
        },
        records: [
          {
            id: 'record-1',
            groupId: GROUP_ID,
            destinationPointId: ROOM_POINT_ID,
            interval: { start: '09:00', end: '10:00' },
            rule: { kind: 'date', date: '0000-02-29' },
          },
        ],
      }),
    )

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-year-zero',
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-year-zero',
      ),
    )
    expect(field('Начало эксперимента')).toHaveValue('0000-02-28T00:00')
    expect(field('Конец эксперимента')).toHaveValue('0000-03-01T00:00')
    expect(field('Дата записи record-1')).toHaveValue('0000-02-29')
    expect(
      document.querySelector(
        '[data-testid="day-tile"][data-date="0000-02-29"]',
      ),
    ).not.toBeNull()

    fireEvent.change(field('Начало эксперимента'), {
      target: { value: '0000-02-28T01:00' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Применить период' }))
    expect(field('Начало эксперимента')).toHaveValue('0000-02-28T01:00')
    fireEvent.change(field('Дата записи record-1'), {
      target: { value: '0000-03-01' },
    })
    expect(field('Дата записи record-1')).toHaveValue('0000-03-01')
    expect(useEditorStore.getState().schedules.draft?.records[0]?.rule).toEqual({
      kind: 'date',
      date: '0000-03-01',
    })
  }, 30000)

  it('не сдвигает явно заданный ручной конец периода ровно на 24 часа', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())

    render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Карта нового расписания').some(
          (option) => option.value === MAP_ID,
        ),
      ).toBe(true),
    )
    fireEvent.change(field('Название нового расписания'), {
      target: { value: 'Ручной конец периода' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Создать расписание' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        expect.any(String),
      ),
    )

    fireEvent.change(field('Начало эксперимента'), {
      target: { value: '2026-03-10T08:00' },
    })
    expect(field('Конец эксперимента')).toHaveValue('2026-03-11T08:00')
    fireEvent.click(screen.getByRole('button', { name: 'Применить период' }))
    expect(field('Конец эксперимента')).toHaveValue('2026-03-11T08:00')

    fireEvent.change(field('Начало эксперимента'), {
      target: { value: '2026-03-10T10:00' },
    })
    expect(field('Начало эксперимента')).toHaveValue('2026-03-10T10:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-03-11T08:00')
  }, 30000)

  it('не теряет неприменённые имя и период при сохранении и повторном входе', async () => {
    const repo = new LocalRepository(getDatabase())
    await repo.saveMap(makeMap())
    await repo.saveGroup(makeGroup())
    await repo.saveSchedule(
      makeSchedule({ id: 'schedule-unapplied', name: 'Старое имя' }),
    )

    const first = render(<SchedulesPage />)
    await waitFor(() =>
      expect(
        selectOptions('Сохранённые расписания').some(
          (option) => option.value === 'schedule-unapplied',
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Открыть' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-unapplied',
      ),
    )

    fireEvent.change(field('Имя расписания'), { target: { value: 'Новое имя' } })
    fireEvent.change(field('Начало эксперимента'), {
      target: { value: '2026-07-01T10:00' },
    })
    fireEvent.change(field('Конец эксперимента'), {
      target: { value: '2026-07-02T11:30' },
    })
    expect(screen.getByTestId('schedule-status')).toHaveTextContent('Не сохранено')

    first.unmount()
    render(<SchedulesPage />)
    await waitFor(() =>
      expect(screen.getByTestId('schedule-workspace')).toHaveAttribute(
        'data-schedule-id',
        'schedule-unapplied',
      ),
    )
    expect(field('Имя расписания')).toHaveValue('Новое имя')
    expect(field('Начало эксперимента')).toHaveValue('2026-07-01T10:00')
    expect(field('Конец эксперимента')).toHaveValue('2026-07-02T11:30')

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() =>
      expect(screen.getByTestId('schedule-notice')).toHaveTextContent('сохранено'),
    )
    const stored = await repo.getSchedule('schedule-unapplied')
    expect(stored?.name).toBe('Новое имя')
    expect(stored?.experiment).toEqual({
      start: '2026-07-01T10:00',
      end: '2026-07-02T11:30',
    })
  }, 30000)
})
