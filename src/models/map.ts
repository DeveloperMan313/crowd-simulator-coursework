import { z } from 'zod'
import { FiniteNumberSchema, IdSchema, NameSchema, PositiveNumberSchema, Vec2Schema, addDuplicateIdIssues } from './common'

export const DEFAULT_ROOM_CAPACITY = 500
export const DEFAULT_ROOM_THROUGHPUT = 2

export const BoundsSchema = z.strictObject({
  x: FiniteNumberSchema,
  y: FiniteNumberSchema,
  width: PositiveNumberSchema,
  height: PositiveNumberSchema,
})

export const VirtualRoomSchema = z.strictObject({
  capacity: z.number().int().positive().finite().default(DEFAULT_ROOM_CAPACITY),
  throughput: PositiveNumberSchema.default(DEFAULT_ROOM_THROUGHPUT),
})

export const ObstacleSchema = z
  .strictObject({
    id: IdSchema,
    name: z.string().trim().max(200).default(''),
    /** Замкнутый контур — заполненное препятствие, открытая ломаная — стена нулевой толщины. */
    closed: z.boolean(),
    vertices: z.array(Vec2Schema),
  })
  .superRefine((obstacle, ctx) => {
    const minimumVertices = obstacle.closed ? 3 : 2
    if (obstacle.vertices.length < minimumVertices) {
      ctx.addIssue({
        code: 'custom',
        path: ['vertices'],
        message: obstacle.closed
          ? 'Замкнутое препятствие должно содержать не менее трёх вершин'
          : 'Открытая стена должна содержать не менее двух вершин',
      })
    }
  })

export const MapPointSchema = z.strictObject({
  id: IdSchema,
  name: NameSchema,
  position: Vec2Schema,
  room: VirtualRoomSchema.default({
    capacity: DEFAULT_ROOM_CAPACITY,
    throughput: DEFAULT_ROOM_THROUGHPUT,
  }),
})

export const MapSchema = z
  .strictObject({
    id: IdSchema,
    name: NameSchema,
    bounds: BoundsSchema,
    obstacles: z.array(ObstacleSchema),
    points: z.array(MapPointSchema),
  })
  .superRefine((map, ctx) => {
    addDuplicateIdIssues(map.obstacles, ctx, ['obstacles'], 'препятствия')
    addDuplicateIdIssues(map.points, ctx, ['points'], 'точки')
  })

export type MapEntity = z.output<typeof MapSchema>
export type MapObstacle = z.output<typeof ObstacleSchema>
export type MapPoint = z.output<typeof MapPointSchema>
export type MapBounds = z.output<typeof BoundsSchema>
