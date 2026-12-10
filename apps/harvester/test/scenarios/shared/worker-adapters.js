const STRATEGY_BINDINGS = Object.freeze([
  Object.freeze({
    strategyId: "legacy-position-reducer",
    execute: async (input = {}) => {
      const { executeLegacyPositionReducerRunnerScenario } = await import("../recovery-seller/runner-adapter.js")
      return executeLegacyPositionReducerRunnerScenario(input)
    },
  }),
  // Historical scenario worker identity retained for stable RS runtime fixtures.
  Object.freeze({
    strategyId: "RS",
    execute: async (input = {}) => {
      const { executeLegacyPositionReducerRunnerScenario } = await import("../recovery-seller/runner-adapter.js")
      return executeLegacyPositionReducerRunnerScenario(input)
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
