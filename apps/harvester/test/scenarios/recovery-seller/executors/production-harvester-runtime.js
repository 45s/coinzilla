import { createLegacyPositionReducerHarvesterRuntimeOptions } from "./production-harvester-runtime-ports.js"
import {
  executeLegacyPositionReducerHarvesterScenario,
  applyLegacyPositionReducerProductionGraphEvent,
  captureLegacyPositionReducerProductionGraphEvidence,
  evaluateLegacyPositionReducerProductionGraphGuard,
} from "./production-harvester-runtime-execution.js"

export function createLegacyPositionReducerHarvesterOptions(request) {
  return createLegacyPositionReducerHarvesterRuntimeOptions(request)
}

export function executeLegacyPositionReducerHarvesterRuntimeScenario(request) {
  return executeLegacyPositionReducerHarvesterScenario(request)
}

export {
  applyLegacyPositionReducerProductionGraphEvent,
  captureLegacyPositionReducerProductionGraphEvidence,
  evaluateLegacyPositionReducerProductionGraphGuard,
}
