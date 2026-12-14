export interface RgbaColor {
  r: number
  g: number
  b: number
  a: number
}

export type CanvasToken =
  | 'background'
  | 'grid'
  | 'boundary'
  | 'obstacle'
  | 'point'
  | 'agent'
  | 'selection'
  | 'route'
  | 'speed'
  | 'zone'
  | 'zoneFill'

export type CanvasPalette = Record<CanvasToken, RgbaColor>

export const CANVAS_TOKEN_VARS: Record<CanvasToken, `--canvas-${string}`> = {
  background: '--canvas-background',
  grid: '--canvas-grid',
  boundary: '--canvas-boundary',
  obstacle: '--canvas-obstacle',
  point: '--canvas-point',
  agent: '--canvas-agent',
  selection: '--canvas-selection',
  route: '--canvas-route',
  speed: '--canvas-speed',
  zone: '--canvas-zone',
  zoneFill: '--canvas-zone-fill',
}

export const CANVAS_TOKENS = Object.keys(CANVAS_TOKEN_VARS) as CanvasToken[]

export function rgbaToNumber(color: RgbaColor): number {
  return ((color.r & 0xff) << 16) | ((color.g & 0xff) << 8) | (color.b & 0xff)
}

export function rgbaToHex(color: RgbaColor): string {
  const hex = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')
  return `#${hex(color.r)}${hex(color.g)}${hex(color.b)}`
}

export function palettesEqual(a: CanvasPalette, b: CanvasPalette): boolean {
  return CANVAS_TOKENS.every(
    (token) =>
      a[token].r === b[token].r &&
      a[token].g === b[token].g &&
      a[token].b === b[token].b &&
      a[token].a === b[token].a,
  )
}

function parseHexColor(value: string): RgbaColor | null {
  const hex = value.slice(1)
  if (!/^[0-9a-f]+$/i.test(hex)) return null
  if (hex.length === 3 || hex.length === 4) {
    const r = Number.parseInt(hex[0]! + hex[0]!, 16)
    const g = Number.parseInt(hex[1]! + hex[1]!, 16)
    const b = Number.parseInt(hex[2]! + hex[2]!, 16)
    const a = hex.length === 4 ? Number.parseInt(hex[3]! + hex[3]!, 16) / 255 : 1
    return { r, g, b, a }
  }
  if (hex.length === 6 || hex.length === 8) {
    const r = Number.parseInt(hex.slice(0, 2), 16)
    const g = Number.parseInt(hex.slice(2, 4), 16)
    const b = Number.parseInt(hex.slice(4, 6), 16)
    const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
    return { r, g, b, a }
  }
  return null
}

function parseRgbChannel(value: string): number | null {
  const trimmed = value.trim()
  if (trimmed.endsWith('%')) {
    const percentage = Number.parseFloat(trimmed.slice(0, -1))
    if (!Number.isFinite(percentage)) return null
    return Math.max(0, Math.min(255, (percentage / 100) * 255))
  }
  const channel = Number.parseFloat(trimmed)
  if (!Number.isFinite(channel)) return null
  return Math.max(0, Math.min(255, channel))
}

function parseAlpha(value: string): number | null {
  const trimmed = value.trim()
  if (trimmed.endsWith('%')) {
    const percentage = Number.parseFloat(trimmed.slice(0, -1))
    if (!Number.isFinite(percentage)) return null
    return Math.max(0, Math.min(1, percentage / 100))
  }
  const alpha = Number.parseFloat(trimmed)
  if (!Number.isFinite(alpha)) return null
  return Math.max(0, Math.min(1, alpha))
}

/** Простой запасной разбор hex/rgb/rgba вне браузера (например, в jsdom). */
export function parseCssColorFallback(value: string): RgbaColor | null {
  const normalized = value.trim().toLowerCase()
  if (normalized.startsWith('#')) {
    return parseHexColor(normalized)
  }

  const match = normalized.match(/^rgba?\((.+)\)$/)
  if (!match) return null
  const body = match[1]!
  const parts = body.includes(',') ? body.split(',').map((part) => part.trim()) : body.split(/[\s/]+/).filter(Boolean)
  if (parts.length < 3) return null
  const r = parseRgbChannel(parts[0]!)
  const g = parseRgbChannel(parts[1]!)
  const b = parseRgbChannel(parts[2]!)
  if (r === null || g === null || b === null) return null
  const a = parts.length >= 4 ? parseAlpha(parts[3]!) : 1
  if (a === null) return null
  return { r, g, b, a }
}

let probeContext: CanvasRenderingContext2D | null | undefined

function getProbeContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  if (probeContext !== undefined) return probeContext
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    probeContext = canvas.getContext('2d', { willReadFrequently: true })
  } catch {
    probeContext = null
  }
  return probeContext
}

/**
 * Преобразует CSS-цвет (включая oklch, var() и полупрозрачные токены) в
 * sRGB RGBA. В браузере цвет растеризуется в 1×1 canvas, чтобы получить
 * итоговые байты без ручного разбора CSS Color 4; вне браузера остаётся
 * разбор hex/rgb.
 */
export function resolveCssColor(value: string): RgbaColor {
  const trimmed = value.trim()
  const fallback = parseCssColorFallback(trimmed)
  const context = getProbeContext()
  if (context) {
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = '#000000'
    context.fillStyle = trimmed
    context.fillRect(0, 0, 1, 1)
    const data = context.getImageData(0, 0, 1, 1).data
    return {
      r: data[0] ?? 0,
      g: data[1] ?? 0,
      b: data[2] ?? 0,
      a: (data[3] ?? 255) / 255,
    }
  }
  return fallback ?? { r: 0, g: 0, b: 0, a: 1 }
}

/** Раскрывает цепочку var(--token) в уже вычисленном стиле. */
export function resolveCssVariable(value: string, style: CSSStyleDeclaration): string {
  let current = value.trim()
  const seen = new Set<string>()
  for (let depth = 0; depth < 10; depth += 1) {
    const match = current.match(/^var\(\s*(--[a-zA-Z0-9-_]+)\s*(?:,\s*(.*))?\)$/)
    if (!match) break
    const variableName = match[1]!
    if (seen.has(variableName)) break
    seen.add(variableName)
    const next = style.getPropertyValue(variableName).trim()
    if (!next) {
      current = match[2]?.trim() ?? ''
      break
    }
    current = next
  }
  return current
}

export function readCanvasPalette(
  style: CSSStyleDeclaration,
  resolveColor: (value: string) => RgbaColor = resolveCssColor,
): CanvasPalette {
  const palette = {} as CanvasPalette
  for (const token of CANVAS_TOKENS) {
    const raw = style.getPropertyValue(CANVAS_TOKEN_VARS[token])
    const resolvedValue = resolveCssVariable(raw, style)
    palette[token] = resolveColor(resolvedValue)
  }
  return palette
}

export function readDocumentCanvasPalette(
  resolveColor: (value: string) => RgbaColor = resolveCssColor,
): CanvasPalette {
  if (typeof document === 'undefined') {
    return Object.fromEntries(CANVAS_TOKENS.map((token) => [token, { r: 0, g: 0, b: 0, a: 1 }])) as CanvasPalette
  }
  return readCanvasPalette(
    getComputedStyle(document.body ?? document.documentElement),
    resolveColor,
  )
}

/**
 * Подписывается на смену темы: изменение классов/стилей на html и body,
 * а также системной цветовой схемы.
 */
export function observeThemeChanges(onChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {}

  const observer =
    typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(() => {
          onChange()
        })

  const options: MutationObserverInit = {
    attributes: true,
    attributeFilter: ['class', 'style', 'data-theme'],
  }
  observer?.observe(document.documentElement, options)
  if (document.body) observer?.observe(document.body, options)

  const media =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null
  const handleMediaChange = () => onChange()
  media?.addEventListener?.('change', handleMediaChange)

  return () => {
    observer?.disconnect()
    media?.removeEventListener?.('change', handleMediaChange)
  }
}
