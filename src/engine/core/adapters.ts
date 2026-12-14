import type { Vec2 } from '@/models/common'
import type { MapEntity } from '@/models/map'
import {
  createNavigationPreparation,
  type FlowField,
  type NavigationProgress,
  type NavigationSystem,
} from '@/engine/navigation'
import type {
  FlowFieldViewFieldMetadata,
  FlowFieldViewGrid,
} from '@/engine/flow-field-view/types'
import {
  PhysicsWorld,
  sampleNavigationDirections,
  type NavigationSamplingRequest,
  type PhysicsInitialState,
  type PhysicsOptions,
} from '@/engine/physics'
import type { ScheduleExitPlacement } from '@/engine/schedules'
import type {
  SimulationPreparationProgress,
  SimulationRouteSnapshot,
} from './types'

/**
 * Узкий адаптер навигации. Контракт навигации может меняться, поэтому
 * ядро обращается только к этому интерфейсу и обычному API sampleDirection
 * без буферных оптимизаций.
 */
export interface SimulationNavigationAdapter {
  readonly maxRadiusM: number
  readonly cellSizeM: number
  readonly unreachableGoalIds: readonly string[]
  readonly unreachableGoalCount: number
  sampleDirections(
    request: NavigationSamplingRequest,
    outDirectionX: Float64Array,
    outDirectionY: Float64Array,
  ): number
  getRoute(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM: number,
  ): SimulationRouteSnapshot
  getRouteLength(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM?: number,
  ): number | null
  /** Метаданные и копии направлений рассчитанных полей без доступа к буферам движка. */
  getFlowFieldGrid(): FlowFieldViewGrid
  listFlowFieldMetadata(): readonly FlowFieldViewFieldMetadata[]
  getFlowFieldMetadata(goalPointId: string): FlowFieldViewFieldMetadata | null
  copyFlowFieldDirections(goalPointId: string): Uint8Array | null
  resetCounters(): void
}

function flowFieldMetadataFromField(
  field: FlowField,
): FlowFieldViewFieldMetadata {
  return {
    goalPointId: field.goalPointId,
    goalPosition: { x: field.goalPosition.x, y: field.goalPosition.y },
    status: field.status,
    unreachableReason: field.unreachableReason,
    anchorCellIndex: field.anchorCellIndex,
    approachPoint: field.approachPoint
      ? { x: field.approachPoint.x, y: field.approachPoint.y }
      : null,
    approachDistanceM: field.approachDistanceM,
    reachableCellCount: field.reachableCellCount,
    directionsBytes: field.directions?.byteLength ?? 0,
  }
}

class NavigationSystemAdapter implements SimulationNavigationAdapter {
  private readonly system: NavigationSystem

  constructor(system: NavigationSystem) {
    this.system = system
  }

  get maxRadiusM(): number {
    return this.system.maxRadiusM
  }

  get cellSizeM(): number {
    return this.system.cellSizeM
  }

  get unreachableGoalIds(): readonly string[] {
    return this.system.unreachableGoalIds
  }

  get unreachableGoalCount(): number {
    return this.system.unreachableGoalCount
  }

  sampleDirections(
    request: NavigationSamplingRequest,
    outDirectionX: Float64Array,
    outDirectionY: Float64Array,
  ): number {
    // Обычный API: sampleNavigationDirections передаёт фактический радиус
    // каждого агента в NavigationSystem.sampleDirection (включая локальный возврат).
    return sampleNavigationDirections(
      this.system,
      request,
      outDirectionX,
      outDirectionY,
    )
  }

  getRoute(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM: number,
  ): SimulationRouteSnapshot {
    const route = this.system.getRoute(
      goalPointId,
      { x: startPosition.x, y: startPosition.y },
      agentRadiusM,
    )
    return {
      goalPointId: route.goalPointId,
      status: route.status,
      points: route.points.map((point) => ({ x: point.x, y: point.y })),
      lengthM: route.lengthM,
      direct: route.direct,
      reason: route.reason,
    }
  }

  getRouteLength(
    goalPointId: string,
    startPosition: Vec2,
    agentRadiusM?: number,
  ): number | null {
    const point = { x: startPosition.x, y: startPosition.y }
    // Фактический радиус передаётся третьим аргументом: он различает
    // общий подход максимального диска и допустимость подхода агента.
    if (agentRadiusM === undefined) {
      return this.system.getRouteLength(goalPointId, point)
    }
    return this.system.getRouteLength(goalPointId, point, agentRadiusM)
  }

  getFlowFieldGrid(): FlowFieldViewGrid {
    const grid = this.system.grid
    return {
      bounds: {
        x: grid.bounds.x,
        y: grid.bounds.y,
        width: grid.bounds.width,
        height: grid.bounds.height,
      },
      cellSizeM: grid.cellSizeM,
      columns: grid.columns,
      rows: grid.rows,
      cellCount: grid.cellCount,
      radiusM: grid.radiusM,
    }
  }

  listFlowFieldMetadata(): readonly FlowFieldViewFieldMetadata[] {
    const result: FlowFieldViewFieldMetadata[] = []
    for (const field of this.system.fields.values()) {
      result.push(flowFieldMetadataFromField(field))
    }
    return result
  }

  getFlowFieldMetadata(
    goalPointId: string,
  ): FlowFieldViewFieldMetadata | null {
    const field = this.system.fields.get(goalPointId)
    return field ? flowFieldMetadataFromField(field) : null
  }

  copyFlowFieldDirections(goalPointId: string): Uint8Array | null {
    const field = this.system.fields.get(goalPointId)
    if (!field || field.status !== 'ready' || !field.directions) return null
    return field.directions.slice()
  }

  resetCounters(): void {
    this.system.resetCounters()
  }
}

export interface SimulationNavigationPreparationInput {
  readonly map: MapEntity
  readonly activeParticipants: readonly {
    readonly radiusM: number
    readonly active?: boolean
  }[]
  readonly goalPointIds: readonly string[]
  readonly cellSizeM: number
}

export function* prepareSimulationNavigation(
  input: SimulationNavigationPreparationInput,
): Generator<NavigationProgress, SimulationNavigationAdapter, void> {
  const iterator = createNavigationPreparation(
    {
      map: input.map,
      activeParticipants: input.activeParticipants,
      goalPointIds: input.goalPointIds,
    },
    { cellSizeM: input.cellSizeM },
  )
  let next = iterator.next()
  while (!next.done) {
    yield next.value
    next = iterator.next()
  }
  return new NavigationSystemAdapter(next.value)
}

export interface SimulationPhysicsState {
  readonly x: Float64Array
  readonly y: Float64Array
  readonly vx: Float64Array
  readonly vy: Float64Array
}

export interface SimulationPhysicsStepInput {
  readonly dt: number
  readonly directionX: ArrayLike<number>
  readonly directionY: ArrayLike<number>
  readonly active?: ArrayLike<boolean | number> | null
}

/**
 * Узкий адаптер физики. Выходы из помещений применяются точечно через
 * PhysicsWorld.placeAgent и не сбрасывают остальных агентов.
 */
export interface SimulationPhysicsAdapter {
  readonly state: SimulationPhysicsState
  readonly maxRadiusM: number
  step(input: SimulationPhysicsStepInput): void
  applyExitPlacements(placements: readonly ScheduleExitPlacement[]): void
  reset(initialState: PhysicsInitialState): void
}

class PhysicsWorldAdapter implements SimulationPhysicsAdapter {
  private readonly world: PhysicsWorld

  constructor(input: {
    readonly map: MapEntity
    readonly count: number
    readonly parameters: {
      readonly radiusM: ArrayLike<number>
      readonly maxSpeedMps: ArrayLike<number>
      readonly accelerationMps2: ArrayLike<number>
    }
    readonly initialState: PhysicsInitialState
    readonly options: PhysicsOptions
  }) {
    this.world = new PhysicsWorld(input)
  }

  get state(): SimulationPhysicsState {
    return this.world.state
  }

  get maxRadiusM(): number {
    return this.world.maxRadiusM
  }

  step(input: SimulationPhysicsStepInput): void {
    this.world.step({
      dt: input.dt,
      navigation: {
        directionX: input.directionX,
        directionY: input.directionY,
      },
      active: input.active,
    })
  }

  applyExitPlacements(placements: readonly ScheduleExitPlacement[]): void {
    for (const placement of placements) {
      this.world.placeAgent(
        placement.agentIndex,
        placement.x,
        placement.y,
      )
    }
  }

  reset(initialState: PhysicsInitialState): void {
    this.world.reset(initialState)
  }
}

export interface SimulationPhysicsFactoryInput {
  readonly map: MapEntity
  readonly count: number
  readonly parameters: {
    readonly radiusM: ArrayLike<number>
    readonly maxSpeedMps: ArrayLike<number>
    readonly accelerationMps2: ArrayLike<number>
  }
  readonly initialState: PhysicsInitialState
  readonly options: PhysicsOptions
}

export function createSimulationPhysics(
  input: SimulationPhysicsFactoryInput,
): SimulationPhysicsAdapter {
  return new PhysicsWorldAdapter(input)
}

export type SimulationNavigationPreparationProgress = Omit<
  SimulationPreparationProgress,
  'phase'
> & {
  readonly phase: 'grid' | 'fields' | 'complete'
}
