import { describe, expect, it } from 'vitest'
import { MapSchema } from '@/models/map'
import { makeMap } from '@/test/fixtures'
import { validateMapForEditing } from './diagnostics'
import {
  hitToleranceMeters,
  normalizeGridStep,
  previewPointOnGrid,
  shouldSnapToGrid,
  snapPointToGrid,
  visibleGridStepMeters,
} from './grid'
import { hitTestMap } from './hit-test'
import {
  measureDraft,
  measureObstacle,
  measureSelection,
  measureVertices,
} from './measurement'

describe('привязка к сетке', () => {
  it('привязывает точку к шагу с учётом начала координат', () => {
    expect(snapPointToGrid({ x: 12.4, y: -1.6 })).toEqual({ x: 12, y: -2 })
    expect(snapPointToGrid({ x: 12.4, y: 7.6 }, 0.5)).toEqual({ x: 12.5, y: 7.5 })
    expect(snapPointToGrid({ x: 12.4, y: 7.6 }, 2, { x: 1, y: 2 })).toEqual({
      x: 13,
      y: 8,
    })
    expect(normalizeGridStep(0)).toBe(1)
    expect(normalizeGridStep(Number.NaN)).toBe(1)
    expect(normalizeGridStep(0.25)).toBe(0.25)
  })

  it('прореживает видимую сетку кратными узлами при плотном масштабе', () => {
    expect(visibleGridStepMeters(7, 8.29)).toBe(7)
    expect(visibleGridStepMeters(7, 1)).toBe(14)
    expect(visibleGridStepMeters(1, 10)).toBe(1)
    expect(visibleGridStepMeters(1, 3)).toBe(5)
    expect(visibleGridStepMeters(1, 100)).toBe(1)
    expect(visibleGridStepMeters(1, 0.05)).toBe(200)
    expect(previewPointOnGrid({ x: 31.9, y: 38.9 }, {
      snapEnabled: true,
      stepMeters: 7,
      origin: { x: 3, y: 2 },
    })).toEqual({ x: 31, y: 37 })
    expect(previewPointOnGrid({ x: 31.9, y: 38.9 }, {
      snapEnabled: true,
      shiftKey: true,
      stepMeters: 7,
      origin: { x: 3, y: 2 },
    })).toEqual({ x: 31.9, y: 38.9 })
    expect(previewPointOnGrid({ x: 31.9, y: 38.9 }, {
      snapEnabled: false,
      stepMeters: 7,
      origin: { x: 3, y: 2 },
    })).toEqual({ x: 31.9, y: 38.9 })
  })

  it('учитывает чекбокс и временный Shift независимо от масштаба', () => {
    expect(shouldSnapToGrid(true, false)).toBe(true)
    expect(shouldSnapToGrid(true, true)).toBe(false)
    expect(shouldSnapToGrid(false, false)).toBe(false)
    expect(shouldSnapToGrid(false, true)).toBe(false)

    expect(hitToleranceMeters(10, 8)).toBeCloseTo(0.8)
    expect(hitToleranceMeters(100, 8)).toBeCloseTo(0.08)
    expect(hitToleranceMeters(0, 8)).toBe(8)
  })
})

describe('измерение длин', () => {
  it('различает открытую ломаную и периметр замкнутого контура', () => {
    const vertices = [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 4 },
    ]
    expect(measureVertices(vertices, false).lengthMeters).toBeCloseTo(7)
    expect(measureVertices(vertices, true).lengthMeters).toBeCloseTo(12)
    expect(measureObstacle({ closed: true, vertices }).edgeLengthsMeters).toEqual([3, 4, 5])
    expect(measureDraft({ closed: false, vertices }, { x: 0, y: 4 }).lengthMeters).toBeCloseTo(10)
    expect(measureDraft({ closed: false, vertices }).lengthMeters).toBeCloseTo(7)
  })

  it('возвращает длину выбранного препятствия независимо от масштаба камеры', () => {
    const map = makeMap()
    const selection = { kind: 'obstacle' as const, obstacleId: 'wall-1', vertexIndex: null }
    expect(measureSelection(map, selection)?.lengthMeters).toBeCloseTo(10)
    expect(measureSelection(map, { kind: 'point', pointId: 'point-start' })).toBeNull()
    expect(measureSelection(null, selection)).toBeNull()
  })
})

describe('попадание указателя', () => {
  it('выбирает вершину, точку и препятствие в понятном приоритете', () => {
    const map = makeMap()
    expect(hitTestMap(map, { x: 30.1, y: 30.1 }, 0.5)).toMatchObject({
      kind: 'vertex',
      obstacleId: 'wall-1',
      vertexIndex: 0,
    })
    expect(hitTestMap(map, { x: 5.2, y: 5.1 }, 0.5)).toMatchObject({
      kind: 'point',
      pointId: 'point-start',
    })
    expect(hitTestMap(map, { x: 35, y: 30.2 }, 0.5)).toMatchObject({
      kind: 'obstacle',
      obstacleId: 'wall-1',
    })
    expect(hitTestMap(map, { x: 62.5, y: 61.5 }, 0.5)).toMatchObject({
      kind: 'obstacle',
      obstacleId: 'obstacle-1',
    })
    expect(hitTestMap(map, { x: 90, y: 90 }, 0.5)).toBeNull()
  })
})

describe('диагностика карты для редактора', () => {
  it('не считает пересечения, вложенность и самопересечения ошибками', () => {
    const map = MapSchema.parse({
      id: 'overlap-map',
      name: 'Пересечения',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      obstacles: [
        {
          id: 'bow-tie',
          name: 'Бантик',
          closed: true,
          vertices: [
            { x: 10, y: 10 },
            { x: 30, y: 30 },
            { x: 10, y: 30 },
            { x: 30, y: 10 },
          ],
        },
        {
          id: 'nested',
          name: 'Вложенный',
          closed: true,
          vertices: [
            { x: 15, y: 15 },
            { x: 25, y: 15 },
            { x: 20, y: 25 },
          ],
        },
        {
          id: 'crossing-wall',
          name: 'Стена',
          closed: false,
          vertices: [
            { x: 5, y: 20 },
            { x: 35, y: 20 },
          ],
        },
      ],
      points: [{ id: 'safe', name: 'Свободная', position: { x: 80, y: 80 } }],
    })
    const report = validateMapForEditing(map)
    expect(report.valid).toBe(true)
    expect(report.formatIssues).toEqual([])
    expect(report.geometry.issues).toEqual([])
    expect(report.diagnostics).toEqual([])
  })

  it('выявляет точки на стене, в препятствии, на границе и вне карты', () => {
    const map = MapSchema.parse({
      id: 'invalid-points',
      name: 'Точки',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      obstacles: [
        {
          id: 'wall',
          closed: false,
          vertices: [
            { x: 30, y: 30 },
            { x: 40, y: 30 },
          ],
        },
        {
          id: 'block',
          closed: true,
          vertices: [
            { x: 60, y: 60 },
            { x: 65, y: 60 },
            { x: 62.5, y: 65 },
          ],
        },
      ],
      points: [
        { id: 'wall-point', name: 'Стена', position: { x: 35, y: 30 } },
        { id: 'inside-point', name: 'Внутри', position: { x: 62.5, y: 61.5 } },
        { id: 'edge-point', name: 'Граница', position: { x: 0, y: 10 } },
        { id: 'outside-point', name: 'Вне', position: { x: -1, y: 10 } },
      ],
    })
    const report = validateMapForEditing(map)
    expect(report.valid).toBe(false)
    const codes = report.diagnostics.map((item) => `${item.pointId}:${item.code}`)
    expect(codes).toContain('wall-point:POINT_ON_WALL')
    expect(codes).toContain('inside-point:POINT_IN_OBSTACLE')
    expect(codes).toContain('edge-point:POINT_ON_BOUNDARY')
    expect(codes.filter((code) => code === 'outside-point:POINT_OUTSIDE_BOUNDS')).toHaveLength(1)
  })

  it('учитывает ошибки схемы без дублирования геометрии', () => {
    const map = makeMap()
    map.name = '   '
    const report = validateMapForEditing(map)
    expect(report.valid).toBe(false)
    expect(report.formatIssues.length).toBeGreaterThan(0)
    expect(report.diagnostics.some((item) => item.source === 'schema')).toBe(true)
  })
})
