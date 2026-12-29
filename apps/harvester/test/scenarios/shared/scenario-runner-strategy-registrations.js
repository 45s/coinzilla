import { getLegacyPositionReducerRunnerCatalog } from "../legacy-position-reducer/runner-adapter.js"
import { legacyPositionReducerScenarioRegistry } from "../legacy-position-reducer/registry/index.js"
import { getCgConservativeScenarioRegistration } from "../conservative/registry/dsr-catalog.js"
import { aggressiveSubmissionOwnershipScenario } from "../aggressive/submission-ownership/scenario.js"
import { gridScenarioRegistry } from "../grid/registry/index.js"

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
  Object.freeze({
    strategyId: "grid",
    strategyKey: "GRID",
    strategyName: "Grid",
    getScenarios: () => gridScenarioRegistry,
  }),
  Object.freeze({
    strategyId: "GC-aggressive",
    strategyKey: "GC_AGGRESSIVE",
    strategyName: "Aggressive",
    getScenarios: () => [aggressiveSubmissionOwnershipScenario],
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
