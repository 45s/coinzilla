import { executeConservativeRunnerScenario as executeApplicationScenario } from "../../../src/application/scenarios/conservative/filter-lifecycle-executor.js"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"

export async function executeConservativeRunnerScenario(input = {}) {
  return executeApplicationScenario(input)
}

export function getConservativeRunnerCatalog() {
  return getCgConservativeScenarioRegistration().scenarios
}
