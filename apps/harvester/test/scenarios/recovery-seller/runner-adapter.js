import {
  executeRecoverySellerRunnerScenario as executeApplicationScenario,
  getRecoverySellerRunnerCatalog,
} from "../../../src/application/scenarios/recovery-seller/scenario-adapter.js"

export { getRecoverySellerRunnerCatalog }

export async function executeRecoverySellerRunnerScenario(input = {}) {
  return executeApplicationScenario(input)
}
