import { createRecoverySellerHarvesterRuntimeOptions } from "./production-harvester-runtime-ports.js"
import { executeRecoverySellerHarvesterScenario } from "./production-harvester-runtime-execution.js"

export function createRecoverySellerHarvesterOptions(request) {
  return createRecoverySellerHarvesterRuntimeOptions(request)
}

export function executeRecoverySellerHarvesterRuntimeScenario(request) {
  return executeRecoverySellerHarvesterScenario(request)
}
