import { executeRecoverySellerRunnerScenario } from "./rs-scenario-adapter.js"
import { executeConservativeScenario } from "./cg-conservative-scenario-adapter.js"
import { executeConservativeRunnerScenario } from "./cg-conservative-filter-scenario-adapter.js"

async function executeConservativeWorkerScenario(options = {}) {
  if (options.scenarioId === "CON-FILTER-002") {
    return executeConservativeRunnerScenario(options)
  }
  return executeConservativeScenario(options)
}

// Strategy-specific bindings are registered only inside the isolated worker process.
export const SCENARIO_WORKER_ADAPTERS = Object.freeze([
  Object.freeze({
    strategyId: "RS",
    execute: executeRecoverySellerRunnerScenario,
  }),
  Object.freeze({
    strategyId: "CG-conservative",
    execute: executeConservativeWorkerScenario,
  }),
])
