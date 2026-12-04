const STRATEGY_BINDINGS = Object.freeze([
  Object.freeze({
    strategyId: "RS",
    execute: async (input = {}) => {
      const { executeRecoverySellerRunnerScenario } = await import("../recovery-seller/runner-adapter.js")
      return executeRecoverySellerRunnerScenario(input)
    },
  }),
  Object.freeze({
    strategyId: "CG-conservative",
    execute: async (input = {}) => {
      const { executeConservativeScenario } = await import("../conservative/runner-adapter.js")
      return executeConservativeScenario(input)
    },
  }),
])

// Load only the selected strategy composition after the worker isolation guards are active.
export const SCENARIO_WORKER_ADAPTERS = STRATEGY_BINDINGS
