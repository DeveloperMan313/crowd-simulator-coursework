import { expect, it } from 'vitest'
import { csv } from './batch-export'

it('CSV объединяет столбцы обеих серий, сохраняет нули и экранирует текст', () => {
  expect(csv([{ title: 'А, "Б"', missing: 0 }, { title: 'В', flow: null }])).toBe(
    '"title","missing","flow"\r\n"А, ""Б""","0",""\r\n"В","",""',
  )
})
