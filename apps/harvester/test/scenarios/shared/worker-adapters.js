const STRATEGY_BINDINGS = Object.freeze([
  Object.freeze({
    strategyId: "legacy-position-reducer",
    execute: async (input = {}) => {
      const { executeLegacyPositionReducerRunnerScenario } = await import("../legacy-position-reducer/runner-adapter.js")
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
  Object.freeze({
    strategyId: "grid",
    execute: async (input = {}) => {
      const { executeGridScenario } = await import("../grid/runner-adapter.js")
      return executeGridScenario(input)
    },
  }),
  Object.freeze({
    strategyId: "GC-aggressive",
    execute: async (input = {}) => {
      const { executeAggressiveSubmissionOwnershipScenario } = await import("../aggressive/submission-ownership/executor.js")
      return executeAggressiveSubmissionOwnershipScenario(input)
    },
  }),
])

// Load only the selected strategy composition after the worker isolation guards are active.
export const SCENARIO_WORKER_ADAPTERS = STRATEGY_BINDINGS
