export const FILTER_MAX_LENGTH = 500
export const FILTER_MAX_NODES = 200

export const FILTER_VARIABLE_NAMES = ['year', 'month', 'day', 'weekday'] as const
export type FilterVariableName = (typeof FILTER_VARIABLE_NAMES)[number]
export type FilterContext = Record<FilterVariableName, number>

const FILTER_VARIABLES = new Set<string>(FILTER_VARIABLE_NAMES)

type FilterNode =
  | { type: 'number'; value: number }
  | { type: 'boolean'; value: boolean }
  | { type: 'variable'; name: FilterVariableName }
  | { type: 'unary'; operator: '!' | '-' | '+'; operand: FilterNode }
  | { type: 'binary'; operator: string; left: FilterNode; right: FilterNode }

type Token =
  | { type: 'number'; value: number; position: number }
  | { type: 'identifier'; value: string; position: number }
  | { type: 'operator'; value: string; position: number }
  | { type: 'leftParen'; position: number }
  | { type: 'rightParen'; position: number }

export class FilterExpressionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FilterExpressionError'
  }
}

function tokenize(expression: string): Token[] {
  const tokens: Token[] = []
  let index = 0

  while (index < expression.length) {
    const char = expression[index]!
    if (/\s/.test(char)) {
      index += 1
      continue
    }

    if (char === '(') {
      tokens.push({ type: 'leftParen', position: index })
      index += 1
      continue
    }
    if (char === ')') {
      tokens.push({ type: 'rightParen', position: index })
      index += 1
      continue
    }

    const twoChar = expression.slice(index, index + 2)
    if (['&&', '||', '<=', '>=', '==', '!='].includes(twoChar)) {
      tokens.push({ type: 'operator', value: twoChar, position: index })
      index += 2
      continue
    }

    if ('+-*/%!<>'.includes(char)) {
      tokens.push({ type: 'operator', value: char, position: index })
      index += 1
      continue
    }

    if (/[0-9]/.test(char)) {
      const match = /^[0-9]+(?:\.[0-9]+)?/.exec(expression.slice(index))
      if (!match) throw new FilterExpressionError(`Некорректное число в позиции ${index}`)
      tokens.push({ type: 'number', value: Number(match[0]), position: index })
      index += match[0].length
      continue
    }

    if (/[A-Za-z_]/.test(char)) {
      const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(expression.slice(index))
      if (!match) throw new FilterExpressionError(`Некорректный идентификатор в позиции ${index}`)
      tokens.push({ type: 'identifier', value: match[0], position: index })
      index += match[0].length
      continue
    }

    throw new FilterExpressionError(
      `Недопустимый символ «${char}» в позиции ${index}: разрешены только числа, переменные фильтра, скобки и арифметико-логические операторы`,
    )
  }

  return tokens
}

class Parser {
  private index = 0
  private nodeCount = 0

  constructor(private readonly tokens: Token[]) {}

  parse(): FilterNode {
    if (this.tokens.length === 0) {
      throw new FilterExpressionError('Выражение фильтра не может быть пустым')
    }
    const node = this.parseOr()
    const rest = this.tokens[this.index]
    if (rest) {
      throw new FilterExpressionError(`Неожиданный токен в позиции ${rest.position}`)
    }
    return node
  }

  private nextNode(node: FilterNode): FilterNode {
    this.nodeCount += 1
    if (this.nodeCount > FILTER_MAX_NODES) {
      throw new FilterExpressionError(
        `Выражение фильтра слишком сложное: допустимо не более ${FILTER_MAX_NODES} узлов`,
      )
    }
    return node
  }

  private peekOperator(value: string): boolean {
    const token = this.tokens[this.index]
    return token?.type === 'operator' && token.value === value
  }

  private consumeOperator(value: string): boolean {
    if (!this.peekOperator(value)) return false
    this.index += 1
    return true
  }

  private parseOr(): FilterNode {
    let left = this.parseAnd()
    while (this.consumeOperator('||')) {
      const right = this.parseAnd()
      left = this.nextNode({ type: 'binary', operator: '||', left, right })
    }
    return left
  }

  private parseAnd(): FilterNode {
    let left = this.parseComparison()
    while (this.consumeOperator('&&')) {
      const right = this.parseComparison()
      left = this.nextNode({ type: 'binary', operator: '&&', left, right })
    }
    return left
  }

  private parseComparison(): FilterNode {
    const left = this.parseAdditive()
    for (const operator of ['<=', '>=', '==', '!=', '<', '>']) {
      if (this.consumeOperator(operator)) {
        const right = this.parseAdditive()
        return this.nextNode({ type: 'binary', operator, left, right })
      }
    }
    return left
  }

  private parseAdditive(): FilterNode {
    let left = this.parseMultiplicative()
    while (true) {
      if (this.consumeOperator('+')) {
        const right = this.parseMultiplicative()
        left = this.nextNode({ type: 'binary', operator: '+', left, right })
      } else if (this.consumeOperator('-')) {
        const right = this.parseMultiplicative()
        left = this.nextNode({ type: 'binary', operator: '-', left, right })
      } else {
        break
      }
    }
    return left
  }

  private parseMultiplicative(): FilterNode {
    let left = this.parseUnary()
    while (true) {
      let operator: string | null = null
      if (this.consumeOperator('*')) operator = '*'
      else if (this.consumeOperator('/')) operator = '/'
      else if (this.consumeOperator('%')) operator = '%'

      if (!operator) break
      const right = this.parseUnary()
      left = this.nextNode({ type: 'binary', operator, left, right })
    }
    return left
  }

  private parseUnary(): FilterNode {
    for (const operator of ['!', '-', '+'] as const) {
      if (this.consumeOperator(operator)) {
        const operand = this.parseUnary()
        return this.nextNode({ type: 'unary', operator, operand })
      }
    }
    return this.parsePrimary()
  }

  private parsePrimary(): FilterNode {
    const token = this.tokens[this.index]
    if (!token) {
      throw new FilterExpressionError('Неожиданный конец выражения фильтра')
    }

    if (token.type === 'number') {
      this.index += 1
      return this.nextNode({ type: 'number', value: token.value })
    }

    if (token.type === 'identifier') {
      this.index += 1
      if (token.value === 'true') return this.nextNode({ type: 'boolean', value: true })
      if (token.value === 'false') return this.nextNode({ type: 'boolean', value: false })
      if (!FILTER_VARIABLES.has(token.value)) {
        throw new FilterExpressionError(
          `Недопустимая переменная «${token.value}»: доступны только ${FILTER_VARIABLE_NAMES.join(', ')}`,
        )
      }
      return this.nextNode({
        type: 'variable',
        name: token.value as FilterVariableName,
      })
    }

    if (token.type === 'leftParen') {
      this.index += 1
      const node = this.parseOr()
      const closing = this.tokens[this.index]
      if (!closing || closing.type !== 'rightParen') {
        throw new FilterExpressionError(`Ожидалась закрывающая скобка в позиции ${token.position}`)
      }
      this.index += 1
      return node
    }

    throw new FilterExpressionError(`Неожиданный токен в позиции ${token.position}`)
  }
}

export function parseFilterExpression(expression: string): FilterNode {
  if (expression.length > FILTER_MAX_LENGTH) {
    throw new FilterExpressionError(
      `Выражение фильтра длиннее допустимых ${FILTER_MAX_LENGTH} символов`,
    )
  }
  const tokens = tokenize(expression)
  return new Parser(tokens).parse()
}

export function isValidFilterExpression(expression: string): boolean {
  try {
    parseFilterExpression(expression)
    return true
  } catch {
    return false
  }
}

export function getFilterExpressionError(expression: string): string | null {
  try {
    parseFilterExpression(expression)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : 'Некорректное выражение фильтра'
  }
}

function requireNumber(value: number | boolean, operator: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new FilterExpressionError(`Оператор «${operator}» требует числовые операнды`)
  }
  return value
}

function requireBoolean(value: number | boolean, operator: string): boolean {
  if (typeof value !== 'boolean') {
    throw new FilterExpressionError(`Оператор «${operator}» требует логические операнды`)
  }
  return value
}

function evaluateNode(node: FilterNode, context: FilterContext): number | boolean {
  switch (node.type) {
    case 'number':
      return node.value
    case 'boolean':
      return node.value
    case 'variable':
      return context[node.name]
    case 'unary': {
      const operand = evaluateNode(node.operand, context)
      if (node.operator === '!') {
        return !requireBoolean(operand, '!')
      }
      const number = requireNumber(operand, node.operator)
      return node.operator === '-' ? -number : number
    }
    case 'binary': {
      if (node.operator === '&&') {
        const left = requireBoolean(evaluateNode(node.left, context), '&&')
        if (!left) return false
        return requireBoolean(evaluateNode(node.right, context), '&&')
      }
      if (node.operator === '||') {
        const left = requireBoolean(evaluateNode(node.left, context), '||')
        if (left) return true
        return requireBoolean(evaluateNode(node.right, context), '||')
      }

      const left = evaluateNode(node.left, context)
      const right = evaluateNode(node.right, context)

      if (['==', '!='].includes(node.operator)) {
        if (typeof left !== typeof right) {
          throw new FilterExpressionError(`Оператор «${node.operator}» требует операнды одного типа`)
        }
        return node.operator === '==' ? left === right : left !== right
      }

      if (['<', '<=', '>', '>='].includes(node.operator)) {
        const leftNumber = requireNumber(left, node.operator)
        const rightNumber = requireNumber(right, node.operator)
        if (node.operator === '<') return leftNumber < rightNumber
        if (node.operator === '<=') return leftNumber <= rightNumber
        if (node.operator === '>') return leftNumber > rightNumber
        return leftNumber >= rightNumber
      }

      const leftNumber = requireNumber(left, node.operator)
      const rightNumber = requireNumber(right, node.operator)
      if (node.operator === '+') return leftNumber + rightNumber
      if (node.operator === '-') return leftNumber - rightNumber
      if (node.operator === '*') return leftNumber * rightNumber
      if (rightNumber === 0) {
        throw new FilterExpressionError('Деление на ноль в выражении фильтра')
      }
      if (node.operator === '/') return leftNumber / rightNumber
      if (node.operator === '%') return leftNumber % rightNumber
      throw new FilterExpressionError(`Недопустимый оператор «${node.operator}»`)
    }
  }
}

export function evaluateFilterExpression(
  expressionOrAst: string | FilterNode,
  context: FilterContext,
): boolean {
  const ast = typeof expressionOrAst === 'string' ? parseFilterExpression(expressionOrAst) : expressionOrAst
  const value = evaluateNode(ast, context)
  if (typeof value !== 'boolean') {
    throw new FilterExpressionError('Фильтр должен возвращать логическое значение')
  }
  return value
}
