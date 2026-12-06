import { getRecoverySellerRunnerCatalog } from "../recovery-seller/runner-adapter.js"
import { recoverySellerScenarioRegistry } from "../recovery-seller/registry/index.js"
import { getCgConservativeScenarioRegistration } from "../conservative/registry/dsr-catalog.js"

const STRATEGY_REGISTRATIONS = Object.freeze([
  Object.freeze({
    strategyId: "RS",
    strategyKey: "RS",
    strategyName: "Recovery Seller",
    getScenarios: () => getRecoverySellerRunnerCatalog({
      scenarioDefinitions: recoverySellerScenarioRegistry,
    }),
  }),
  Object.freeze({
    strategyId: "CG-conservative",
    strategyKey: "CG_CONSERVATIVE",
    strategyName: "Conservative",
    getScenarios: () => getCgConservativeScenarioRegistration().scenarios,
  }),
])

export function getScenarioRunnerStrategyRegistrations() {
  return Object.freeze(STRATEGY_REGISTRATIONS.map((registration) =>
    Object.freeze({
      strategyId: registration.strategyId,
      strategyKey: registration.strategyKey,
      strategyName: registration.strategyName,
      scenarios: registration.getScenarios(),
    })))
}
