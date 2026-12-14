import type { Agent } from '@/models/group'

/** Русские имена в именительном падеже (мужские и женские формы). */
const MALE_FIRST_NAMES = [
  'Александр',
  'Алексей',
  'Андрей',
  'Антон',
  'Артём',
  'Борис',
  'Вадим',
  'Валентин',
  'Валерий',
  'Василий',
  'Виктор',
  'Виталий',
  'Владимир',
  'Владислав',
  'Вячеслав',
  'Геннадий',
  'Георгий',
  'Григорий',
  'Даниил',
  'Денис',
  'Дмитрий',
  'Евгений',
  'Егор',
  'Иван',
  'Игорь',
  'Илья',
  'Кирилл',
  'Константин',
  'Лев',
  'Леонид',
  'Максим',
  'Матвей',
  'Михаил',
  'Никита',
  'Николай',
  'Олег',
  'Павел',
  'Пётр',
  'Роман',
  'Руслан',
  'Сергей',
  'Станислав',
  'Степан',
  'Тимофей',
  'Фёдор',
  'Юрий',
  'Ярослав',
] as const

const FEMALE_FIRST_NAMES = [
  'Александра',
  'Алина',
  'Алиса',
  'Алла',
  'Анастасия',
  'Анна',
  'Антонина',
  'Валентина',
  'Валерия',
  'Варвара',
  'Василиса',
  'Вера',
  'Вероника',
  'Виктория',
  'Галина',
  'Дарья',
  'Диана',
  'Ева',
  'Евгения',
  'Екатерина',
  'Елена',
  'Елизавета',
  'Жанна',
  'Зоя',
  'Инна',
  'Ирина',
  'Кира',
  'Ксения',
  'Лариса',
  'Любовь',
  'Людмила',
  'Маргарита',
  'Марина',
  'Мария',
  'Надежда',
  'Наталья',
  'Нина',
  'Оксана',
  'Ольга',
  'Полина',
  'Раиса',
  'Светлана',
  'София',
  'Тамара',
  'Татьяна',
  'Ульяна',
  'Юлия',
  'Яна',
] as const

const MALE_SURNAMES = [
  'Александров',
  'Алексеев',
  'Андреев',
  'Антонов',
  'Белов',
  'Богданов',
  'Борисов',
  'Васильев',
  'Виноградов',
  'Владимиров',
  'Волков',
  'Воробьёв',
  'Гаврилов',
  'Герасимов',
  'Голубев',
  'Григорьев',
  'Громов',
  'Гусев',
  'Давыдов',
  'Дмитриев',
  'Егоров',
  'Ершов',
  'Жуков',
  'Захаров',
  'Иванов',
  'Игнатьев',
  'Ильин',
  'Казаков',
  'Калинин',
  'Капустин',
  'Карпов',
  'Кириллов',
  'Кислицын',
  'Ковалёв',
  'Козлов',
  'Комаров',
  'Кондратьев',
  'Королёв',
  'Котов',
  'Кузнецов',
  'Куликов',
  'Лебедев',
  'Макаров',
  'Максимов',
  'Марков',
  'Медведев',
  'Михайлов',
  'Морозов',
  'Наумов',
  'Никитин',
  'Николаев',
  'Новиков',
  'Орлов',
  'Осипов',
  'Павлов',
  'Петров',
  'Попов',
  'Романов',
  'Семёнов',
  'Сергеев',
  'Смирнов',
  'Соболев',
  'Соколов',
  'Соловьёв',
  'Степанов',
  'Тарасов',
  'Титов',
  'Фёдоров',
  'Филиппов',
  'Фомин',
  'Цветков',
  'Чернов',
  'Щербаков',
  'Яковлев',
] as const

const FEMALE_SURNAMES = [
  'Александрова',
  'Алексеева',
  'Андреева',
  'Антонова',
  'Белова',
  'Богданова',
  'Борисова',
  'Васильева',
  'Виноградова',
  'Владимирова',
  'Волкова',
  'Воробьёва',
  'Гаврилова',
  'Герасимова',
  'Голубева',
  'Григорьева',
  'Громова',
  'Гусева',
  'Давыдова',
  'Дмитриева',
  'Егорова',
  'Ершова',
  'Жукова',
  'Захарова',
  'Иванова',
  'Игнатьева',
  'Ильина',
  'Казакова',
  'Калинина',
  'Капустина',
  'Карпова',
  'Кириллова',
  'Кислицына',
  'Ковалёва',
  'Козлова',
  'Комарова',
  'Кондратьева',
  'Королёва',
  'Котова',
  'Кузнецова',
  'Куликова',
  'Лебедева',
  'Макарова',
  'Максимова',
  'Маркова',
  'Медведева',
  'Михайлова',
  'Морозова',
  'Наумова',
  'Никитина',
  'Николаева',
  'Новикова',
  'Орлова',
  'Осипова',
  'Павлова',
  'Петрова',
  'Попова',
  'Романова',
  'Семёнова',
  'Сергеева',
  'Смирнова',
  'Соболева',
  'Соколова',
  'Соловьёва',
  'Степанова',
  'Тарасова',
  'Титова',
  'Фёдорова',
  'Филиппова',
  'Фомина',
  'Цветкова',
  'Чернова',
  'Щербакова',
  'Яковлева',
] as const

const MALE_PATRONYMICS = [
  'Александрович',
  'Алексеевич',
  'Андреевич',
  'Антонович',
  'Борисович',
  'Вадимович',
  'Валентинович',
  'Валерьевич',
  'Васильевич',
  'Викторович',
  'Витальевич',
  'Владимирович',
  'Владиславович',
  'Вячеславович',
  'Геннадьевич',
  'Георгиевич',
  'Григорьевич',
  'Данилович',
  'Денисович',
  'Дмитриевич',
  'Евгеньевич',
  'Егорович',
  'Иванович',
  'Игоревич',
  'Ильич',
  'Кириллович',
  'Константинович',
  'Львович',
  'Леонидович',
  'Максимович',
  'Матвеевич',
  'Михайлович',
  'Никитич',
  'Николаевич',
  'Олегович',
  'Павлович',
  'Петрович',
  'Романович',
  'Русланович',
  'Сергеевич',
  'Станиславович',
  'Степанович',
  'Тимофеевич',
  'Фёдорович',
  'Юрьевич',
  'Ярославович',
] as const

const FEMALE_PATRONYMICS = [
  'Александровна',
  'Алексеевна',
  'Андреевна',
  'Антоновна',
  'Борисовна',
  'Вадимовна',
  'Валентиновна',
  'Валерьевна',
  'Васильевна',
  'Викторовна',
  'Витальевна',
  'Владимировна',
  'Владиславовна',
  'Вячеславовна',
  'Геннадьевна',
  'Георгиевна',
  'Григорьевна',
  'Даниловна',
  'Денисовна',
  'Дмитриевна',
  'Евгеньевна',
  'Егоровна',
  'Ивановна',
  'Игоревна',
  'Ильинична',
  'Кирилловна',
  'Константиновна',
  'Львовна',
  'Леонидовна',
  'Максимовна',
  'Матвеевна',
  'Михайловна',
  'Никитична',
  'Николаевна',
  'Олеговна',
  'Павловна',
  'Петровна',
  'Романовна',
  'Руслановна',
  'Сергеевна',
  'Станиславовна',
  'Степановна',
  'Тимофеевна',
  'Фёдоровна',
  'Юрьевна',
  'Ярославовна',
] as const

/** Три набора русских строк ФИО, используемые генератором. */
export const RUSSIAN_FIRST_NAMES: readonly string[] = [
  ...MALE_FIRST_NAMES,
  ...FEMALE_FIRST_NAMES,
]
export const RUSSIAN_SURNAMES: readonly string[] = [
  ...MALE_SURNAMES,
  ...FEMALE_SURNAMES,
]
export const RUSSIAN_PATRONYMICS: readonly string[] = [
  ...MALE_PATRONYMICS,
  ...FEMALE_PATRONYMICS,
]

export const GENERATED_RADIUS_RANGE_M = [0.2, 0.35] as const
export const GENERATED_MAX_SPEED_RANGE_MPS = [1.0, 1.8] as const
export const GENERATED_ACCELERATION_MPS2 = 1.5

export interface GenerateAgentsOptions {
  count: number
  seed: string | number
  /** Индекс первого генерируемого агента; продолжает детерминированную последовательность. */
  startIndex?: number
  /** Позволяет вызывающему коду выдать уникальные ID с учётом других групп. */
  createId?: (index: number, sequence: number) => string
}

function hashSeed(value: string): number {
  let h1 = 0xdeadbeef ^ value.length
  let h2 = 0x41c6ce57 ^ value.length
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

function createSeededRandom(seed: string | number): () => number {
  let state = hashSeed(String(seed))
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(items: readonly T[], random: () => number): T {
  const index = Math.floor(random() * items.length)
  return items[Math.min(index, items.length - 1)]!
}

function roundToHundredths(value: number): number {
  return Math.round(value * 100) / 100
}

function randomInRange(min: number, max: number, random: () => number): number {
  const value = roundToHundredths(min + random() * (max - min))
  return Math.min(max, Math.max(min, value))
}

function seedToken(seed: string | number): string {
  return hashSeed(String(seed)).toString(36)
}

function generateAgent(
  seed: string | number,
  index: number,
  id: string,
): Agent {
  const random = createSeededRandom(`${String(seed)}:${index}`)
  const isFemale = random() >= 0.5
  const surname = pick(isFemale ? FEMALE_SURNAMES : MALE_SURNAMES, random)
  const firstName = pick(isFemale ? FEMALE_FIRST_NAMES : MALE_FIRST_NAMES, random)
  const patronymic = pick(isFemale ? FEMALE_PATRONYMICS : MALE_PATRONYMICS, random)
  const radiusM = randomInRange(
    GENERATED_RADIUS_RANGE_M[0],
    GENERATED_RADIUS_RANGE_M[1],
    random,
  )
  const maxSpeedMps = randomInRange(
    GENERATED_MAX_SPEED_RANGE_MPS[0],
    GENERATED_MAX_SPEED_RANGE_MPS[1],
    random,
  )
  return {
    id,
    fullName: `${surname} ${firstName} ${patronymic}`,
    radiusM,
    maxSpeedMps,
    accelerationMps2: GENERATED_ACCELERATION_MPS2,
  }
}

/**
 * Детерминированно генерирует участников по seed. ФИО и параметры зависят от
 * seed и индекса агента, поэтому одинаковый seed воспроизводит тот же набор.
 */
export function generateAgents(options: GenerateAgentsOptions): Agent[] {
  const { count, seed, createId } = options
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('Число генерируемых участников должно быть неотрицательным целым числом')
  }
  const startIndex = options.startIndex ?? 0
  if (!Number.isInteger(startIndex) || startIndex < 0) {
    throw new RangeError('Начальный индекс должен быть неотрицательным целым числом')
  }
  const token = seedToken(seed)
  const result: Agent[] = []
  for (let sequence = 0; sequence < count; sequence += 1) {
    const index = startIndex + sequence
    const id = createId
      ? createId(index, sequence)
      : `agent-${token}-${index + 1}`
    result.push(generateAgent(seed, index, id))
  }
  return result
}

/** Создаёт уникальный ID агента с учётом уже занятых ID всех известных групп. */
export function createUniqueAgentId(usedIds: Set<string>): string {
  const suffix = (): string => {
    const cryptoApi = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
      return cryptoApi.randomUUID()
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
  let candidate = `agent-${suffix()}`
  while (usedIds.has(candidate)) {
    candidate = `agent-${suffix()}`
  }
  usedIds.add(candidate)
  return candidate
}
