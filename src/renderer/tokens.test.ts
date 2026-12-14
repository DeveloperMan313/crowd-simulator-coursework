import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CANVAS_TOKENS,
  CANVAS_TOKEN_VARS,
  observeThemeChanges,
  palettesEqual,
  parseCssColorFallback,
  readCanvasPalette,
  resolveCssVariable,
  rgbaToHex,
  rgbaToNumber,
  type CanvasPalette,
  type RgbaColor,
} from './tokens'

function fakeStyle(values: Record<string, string>): CSSStyleDeclaration {
  return {
    getPropertyValue: (name: string) => values[name] ?? '',
  } as CSSStyleDeclaration
}

afterEach(() => {
  document.documentElement.classList.remove('dark')
  document.documentElement.removeAttribute('style')
  document.body.classList.remove('dark')
})

describe('CSS-токены canvas', () => {
  it('связывает все --canvas-* токены с globals.css и тёмной темой', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'src/styles/globals.css'), 'utf8')
    for (const variable of Object.values(CANVAS_TOKEN_VARS)) {
      expect(css).toContain(`${variable}:`)
    }
    expect(CANVAS_TOKENS).toHaveLength(Object.keys(CANVAS_TOKEN_VARS).length)
    expect(new Set(CANVAS_TOKENS).size).toBe(CANVAS_TOKENS.length)

    const darkBlock = css.slice(css.indexOf('.dark {'))
    expect(darkBlock).toContain('--canvas-grid:')
    expect(darkBlock).toContain('--canvas-point:')
  })

  it('раскрывает var() и читает палитру из вычисленного стиля', () => {
    const style = fakeStyle({
      '--canvas-background': 'var(--background)',
      '--background': 'rgb(10, 20, 30)',
      '--canvas-grid': 'rgba(1, 2, 3, 0.5)',
      '--canvas-boundary': '#112233',
      '--canvas-obstacle': 'var(--muted-foreground)',
      '--muted-foreground': 'oklch(0.5 0 0)',
      ...Object.fromEntries(
        CANVAS_TOKENS.filter(
          (token) => !['background', 'grid', 'boundary', 'obstacle'].includes(token),
        ).map((token) => [CANVAS_TOKEN_VARS[token], '#abcdef']),
      ),
    })

    const colors: Record<string, RgbaColor> = {
      'rgb(10, 20, 30)': { r: 10, g: 20, b: 30, a: 1 },
      'rgba(1, 2, 3, 0.5)': { r: 1, g: 2, b: 3, a: 0.5 },
      '#112233': { r: 17, g: 34, b: 51, a: 1 },
      'oklch(0.5 0 0)': { r: 128, g: 128, b: 128, a: 1 },
      '#abcdef': { r: 171, g: 205, b: 239, a: 1 },
    }
    const palette = readCanvasPalette(style, (value) => colors[value] ?? { r: 0, g: 0, b: 0, a: 1 })

    expect(palette.background).toEqual({ r: 10, g: 20, b: 30, a: 1 })
    expect(palette.grid).toEqual({ r: 1, g: 2, b: 3, a: 0.5 })
    expect(palette.boundary).toEqual({ r: 17, g: 34, b: 51, a: 1 })
    expect(palette.obstacle).toEqual({ r: 128, g: 128, b: 128, a: 1 })
    expect(palette.point).toEqual({ r: 171, g: 205, b: 239, a: 1 })
  })

  it('раскрывает вложенные var() и защищается от циклов', () => {
    const style = fakeStyle({
      '--a': 'var(--b)',
      '--b': 'var(--c, #000000)',
      '--c': 'rgb(5, 6, 7)',
      '--loop-a': 'var(--loop-b)',
      '--loop-b': 'var(--loop-a)',
    })
    expect(resolveCssVariable('var(--a)', style)).toBe('rgb(5, 6, 7)')
    expect(resolveCssVariable('var(--missing, #ffffff)', style)).toBe('#ffffff')
    expect(resolveCssVariable('var(--loop-a)', style)).toBe('var(--loop-a)')
  })

  it('разбирает hex и rgb в запасном пути и преобразует цвета для Pixi', () => {
    expect(parseCssColorFallback('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 })
    expect(parseCssColorFallback('#11223380')).toEqual({
      r: 17,
      g: 34,
      b: 51,
      a: 128 / 255,
    })
    expect(parseCssColorFallback('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30, a: 1 })
    expect(parseCssColorFallback('rgba(10, 20, 30, 25%)')).toEqual({
      r: 10,
      g: 20,
      b: 30,
      a: 0.25,
    })
    expect(parseCssColorFallback('oklch(0.5 0 0)')).toBeNull()

    expect(rgbaToNumber({ r: 0x12, g: 0x34, b: 0x56, a: 1 })).toBe(0x123456)
    expect(rgbaToHex({ r: 0x12, g: 0x34, b: 0x56, a: 1 })).toBe('#123456')
  })

  it('сравнивает палитры и замечает изменение темы', async () => {
    const palette: CanvasPalette = Object.fromEntries(
      CANVAS_TOKENS.map((token) => [token, { r: 1, g: 2, b: 3, a: 1 }]),
    ) as CanvasPalette
    const same = Object.fromEntries(
      CANVAS_TOKENS.map((token) => [token, { r: 1, g: 2, b: 3, a: 1 }]),
    ) as CanvasPalette
    expect(palettesEqual(palette, same)).toBe(true)
    const changed = { ...same, grid: { r: 9, g: 9, b: 9, a: 1 } }
    expect(palettesEqual(palette, changed)).toBe(false)

    const onChange = vi.fn()
    const stop = observeThemeChanges(onChange)

    document.documentElement.classList.add('dark')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onChange).toHaveBeenCalledTimes(1)

    document.body.classList.add('dark')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onChange).toHaveBeenCalledTimes(2)

    stop()
    document.documentElement.classList.remove('dark')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onChange).toHaveBeenCalledTimes(2)
  })
})
