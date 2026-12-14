export {
  SimulationCanvas,
  type SimulationCanvasProps,
} from './simulation-canvas'
export {
  normalizeSimulationSnapshot,
  type NormalizedSimulationSnapshot,
  type SimulationCanvasSnapshot,
  type SimulationFrame,
} from './snapshot'
export type { SimulationCanvasAgent } from './types'
export {
  AGENT_HIT_TOLERANCE_PX,
  POINT_HIT_RADIUS_PX,
  VELOCITY_VECTOR_SECONDS,
  computeVelocityArrow,
  formatOccupancy,
  occupancyRatio,
  pickAgentAtWorldPoint,
  pickMapPointAtWorldPoint,
  type VelocityArrow,
} from './geometry'
export {
  describeScheduleRule,
  findScheduleRecord,
  formatPointLabel,
  getPointName,
} from './schedule-format'
export {
  getGroupOccurrences,
  getGroupOccurrencesForPeriod,
  observeSelectedTarget,
  resolveActiveRecord,
  type GroupOccurrence,
  type RecordHistoryEntry,
  type ResolvedActiveRecord,
} from './active-record'
