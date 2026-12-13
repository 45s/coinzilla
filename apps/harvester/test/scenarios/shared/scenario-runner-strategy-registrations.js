import { getLegacyPositionReducerRunnerCatalog } from "../legacy-position-reducer/runner-adapter.js"
import { legacyPositionReducerScenarioRegistry } from "../legacy-position-reducer/registry/index.js"
import { getCgConservativeScenarioRegistration } from "../conservative/registry/dsr-catalog.js"

const STRATEGY_REGISTRATIONS = Object.freeze([
  Object.freeze({
    strategyId: "legacy-position-reducer",
    strategyKey: "LPR",
    strategyName: "Legacy Position Reducer",
    getScenarios: () => getLegacyPositionReducerRunnerCatalog({
      scenarioDefinitions: legacyPositionReducerScenarioRegistry,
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
