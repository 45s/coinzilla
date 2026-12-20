import { createLegacyPositionReducerHarvesterRuntimeOptions } from "./production-harvester-runtime-ports.js"
import {
  executeLegacyPositionReducerHarvesterScenario,
  executeLegacyPositionReducerHarvesterNoActionScenario,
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

// Compatibility exports for existing HSR scenario integrations.
export const createRecoverySellerHarvesterOptions = createLegacyPositionReducerHarvesterOptions
export const executeRecoverySellerHarvesterRuntimeScenario = executeLegacyPositionReducerHarvesterRuntimeScenario

export {
  applyLegacyPositionReducerProductionGraphEvent,
  captureLegacyPositionReducerProductionGraphEvidence,
  evaluateLegacyPositionReducerProductionGraphGuard,
}

export function executeLegacyPositionReducerHarvesterNoActionRuntimeScenario(request) {
  return executeLegacyPositionReducerHarvesterNoActionScenario(request)
}
