import {
  executeRecoverySellerRunnerScenario,
  getRecoverySellerRunnerCatalog,
} from "../recovery-seller/runner-adapter.js"
import { executeConservativeScenario } from "../conservative/runner-adapter.js"
import { getCgConservativeScenarioRegistration } from "../conservative/registry/dsr-catalog.js"

const STRATEGY_BINDINGS = Object.freeze([
  Object.freeze({
    strategyId: "RS",
    strategyName: "Recovery Seller",
    getScenarios: getRecoverySellerRunnerCatalog,
    execute: executeRecoverySellerRunnerScenario,
  }),
  Object.freeze({
    strategyId: "CG-conservative",
    strategyName: "Conservative",
    getScenarios: () => getCgConservativeScenarioRegistration().scenarios,
    execute: executeConservativeScenario,
  }),
])

// Both the public catalogue and isolated worker dispatch derive from this one composition.
export const SCENARIO_WORKER_ADAPTERS = Object.freeze(STRATEGY_BINDINGS.map((binding) =>
  Object.freeze({
    strategyId: binding.strategyId,
    execute: binding.execute,
  })))

export function getScenarioRunnerStrategyRegistrations() {
  return Object.freeze(STRATEGY_BINDINGS.map((binding) =>
    Object.freeze({
      strategyId: binding.strategyId,
      strategyName: binding.strategyName,
      scenarios: binding.getScenarios(),
    })))
}
