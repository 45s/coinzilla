import { executeRecoverySellerRunnerScenario } from "../recovery-seller/runner-adapter.js"
import { executeConservativeScenario } from "../conservative/runner-adapter.js"

// Strategy-owned executor bindings are loaded by the generic isolated worker.
export const SCENARIO_WORKER_ADAPTERS = Object.freeze([
  Object.freeze({
    strategyId: "RS",
    execute: executeRecoverySellerRunnerScenario,
  }),
  Object.freeze({
    strategyId: "CG-conservative",
    execute: executeConservativeScenario,
  }),
])
