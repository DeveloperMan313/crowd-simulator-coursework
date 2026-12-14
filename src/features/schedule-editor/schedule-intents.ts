let latestIntent = 0

/**
 * Единый порядок пользовательских намерений редактора расписания.
 * Каждая новая команда (открыть, создать, сохранить, импортировать)
 * инвалидирует асинхронные UI-результаты более ранних команд.
 */
export function beginScheduleIntent(): number {
  latestIntent += 1
  return latestIntent
}

export function isCurrentScheduleIntent(token: number): boolean {
  return token === latestIntent
}

export function invalidateScheduleIntents(): void {
  latestIntent += 1
}
