import { executeRecoverySellerRunnerScenario } from "./rs-scenario-adapter.js"
import { executeConservativeRunnerScenario } from "./cg-conservative-scenario-adapter.js"

// Strategy-specific bindings are registered only inside the isolated worker process.
export const SCENARIO_WORKER_ADAPTERS = Object.freeze([
  Object.freeze({
    strategyId: "RS",
    execute: executeRecoverySellerRunnerScenario,
  }),
  Object.freeze({
    strategyId: "CG-conservative",
    execute: executeConservativeRunnerScenario,
  }),
])
