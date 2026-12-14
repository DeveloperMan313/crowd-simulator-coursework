export {
  DEFAULT_PHYSICS_COLLISION_ITERATIONS,
  DEFAULT_PHYSICS_FOLLOW_WEIGHT,
  DEFAULT_PHYSICS_MAX_DEVIATION_DEG,
  DEFAULT_PHYSICS_NEIGHBOR_RADIUS_M,
  DEFAULT_PHYSICS_OVERLAP_TOLERANCE_M,
  DEFAULT_PHYSICS_SEPARATION_WEIGHT,
  PhysicsWorld,
  normalizePhysicsOptions,
  type NormalizedPhysicsOptions,
  type PhysicsAgentParameters,
  type PhysicsAgentState,
  type PhysicsInitialState,
  type PhysicsNavigationInput,
  type PhysicsOptions,
  type PhysicsStepInput,
  type PhysicsWorldInput,
} from './physics-world'
export {
  sampleNavigationDirections,
  type NavigationSamplingRequest,
  type PhysicsGoalResolver,
  type PhysicsGoalSource,
  type PhysicsNavigationDirectionSample,
  type PhysicsNavigationSource,
} from './navigation-adapter'
export { PreparedPhysicsGeometry } from './collision-geometry'
