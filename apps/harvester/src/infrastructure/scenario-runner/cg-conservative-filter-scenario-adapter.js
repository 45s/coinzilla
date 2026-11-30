import { executeConservativeRunnerScenario as executeApplicationScenario } from "../../application/scenarios/conservative/filter-lifecycle-executor.js"
import { getCgConservativeScenarioRegistration } from "./cg-conservative-scenario-catalog.js"

export async function executeConservativeRunnerScenario(input = {}) {
  return executeApplicationScenario(input)
}

export function getConservativeRunnerCatalog() {
  return getCgConservativeScenarioRegistration().scenarios
}
