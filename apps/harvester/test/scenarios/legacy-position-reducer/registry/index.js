import { LPR_CONFIG_FIELD_IDS } from "./config-fields.js"
import { LPR_DECISION_IDS } from "./decisions.js"
import { LPR_DOMAIN_RULE_IDS } from "./domain-rules.js"
import { LPR_INVARIANT_IDS } from "./invariants.js"
import { LPR_CYCLE_STATE_IDS } from "./states.js"
import { LPR_TRANSITION_IDS } from "./transitions.js"
import { discoverScenarioDefinitions } from "../../shared/discover-scenario-definitions.js"

const discoveredScenarioDefinitions = await discoverScenarioDefinitions({
  rootUrl: new URL("../", import.meta.url),
})
const authorizationCustodyScenarios = discoveredScenarioDefinitions.filter(
  ({ family }) => family === "RS-001",
)
if (authorizationCustodyScenarios.length !== 14) {
  throw new Error(`Expected 14 discovered LPR RS-001 authorization/custody cases; found ${authorizationCustodyScenarios.length}.`)
}
export const legacyPositionReducerBuyAccountingScenarios = discoveredScenarioDefinitions.filter(
  ({ id }) => id.startsWith("RS-002-") && Number(id.slice("RS-002-".length)) <= 21,
)
if (legacyPositionReducerBuyAccountingScenarios.length !== 21) {
  throw new Error(`Expected 21 discovered LPR RS-002 BUY accounting cases; found ${legacyPositionReducerBuyAccountingScenarios.length}.`)
}
export const legacyPositionReducerProductionBuyFillScenarios = discoveredScenarioDefinitions.filter(
  ({ id }) => id === "RS-002-022" || id === "RS-002-023",
)
if (legacyPositionReducerProductionBuyFillScenarios.length !== 2) {
  throw new Error(`Expected two discovered production BUY Fill cases; found ${legacyPositionReducerProductionBuyFillScenarios.length}.`)
}
export const legacyPositionReducerMixedSellFillAccountingScenarios = discoveredScenarioDefinitions.filter(({ id }) => id.startsWith("RS-006-"))
if (legacyPositionReducerMixedSellFillAccountingScenarios.length !== 7) {
  throw new Error(`Expected seven discovered LPR RS-006 cases; found ${legacyPositionReducerMixedSellFillAccountingScenarios.length}.`)
}
const LEGACY_POSITION_REDUCER_RUNTIME_SCENARIOS = discoveredScenarioDefinitions.filter(
  ({ family }) => family === "LPR-RUNTIME",
)
if (LEGACY_POSITION_REDUCER_RUNTIME_SCENARIOS.length !== 28) {
  throw new Error(`Expected 28 discovered LPR runtime scenarios; found ${LEGACY_POSITION_REDUCER_RUNTIME_SCENARIOS.length}.`)
}
export const legacyPositionReducerMixedSellPlanningScenarios = discoveredScenarioDefinitions.filter(
  ({ family }) => family === "RS-003",
)
if (legacyPositionReducerMixedSellPlanningScenarios.length !== 12) {
  throw new Error(`Expected 12 discovered LPR RS-003 mixed-SELL planning cases; found ${legacyPositionReducerMixedSellPlanningScenarios.length}.`)
}
const legacyPositionReducerSimpleCycleScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-005-016",
)
if (!legacyPositionReducerSimpleCycleScenario) {
  throw new Error("The per-case LPR scenario RS-005-016 scenario folder was not discovered.")
}
const legacyPositionReducerProfitabilityAllGatesScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-004-011",
)
if (!legacyPositionReducerProfitabilityAllGatesScenario) {
  throw new Error("The per-case LPR scenario RS-004-011 scenario folder was not discovered.")
}
const legacyPositionReducerStopAdmissionScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-009-001",
)
if (!legacyPositionReducerStopAdmissionScenario) {
  throw new Error("The per-case LPR scenario RS-009-001 scenario folder was not discovered.")
}
const legacyPositionReducerSharedMarketVolatilityScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-008-017",
)
if (!legacyPositionReducerSharedMarketVolatilityScenario) {
  throw new Error("The per-case LPR scenario RS-008-017 scenario folder was not discovered.")
}
const legacyPositionReducerSharedQuoteReservationScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-008-018",
)
if (!legacyPositionReducerSharedQuoteReservationScenario) {
  throw new Error("The per-case LPR scenario RS-008-018 scenario folder was not discovered.")
}

export {
  LPR_CONFIG_FIELD_IDS,
  LPR_DECISION_IDS,
  LPR_DOMAIN_RULE_IDS,
  LPR_INVARIANT_IDS,
  LPR_CYCLE_STATE_IDS,
  LPR_TRANSITION_IDS,
}
export { defineScenario } from "../../shared/define-scenario.js"
export { validateLegacyPositionReducerScenarioRegistry } from "./validate-registry.js"

export {
  authorizationCustodyScenarios,
  legacyPositionReducerBuyAccountingScenarios,
  legacyPositionReducerProductionBuyFillScenarios,
  legacyPositionReducerStopAdmissionScenario,
  legacyPositionReducerSimpleCycleScenario,
  legacyPositionReducerProfitabilityAllGatesScenario,
  legacyPositionReducerSharedMarketVolatilityScenario,
  legacyPositionReducerSharedQuoteReservationScenario,
  legacyPositionReducerMixedSellPlanningScenarios,
  legacyPositionReducerMixedSellFillAccountingScenarios,
  LEGACY_POSITION_REDUCER_RUNTIME_SCENARIOS,
}

export const legacyPositionReducerScenarioRegistry = Object.freeze([
  ...discoveredScenarioDefinitions,
])

// Compatibility export for historical HSR registry consumers; the registry contains only canonical LPR scenarios.
export const recoverySellerScenarioRegistry = legacyPositionReducerScenarioRegistry

 // Bounded aliases for historical HSR and DSR imports; all aliases resolve to canonical LPR scenario definitions.
export const recoverySellerBuyAccountingScenarios = legacyPositionReducerBuyAccountingScenarios
export const recoverySellerProductionBuyFillScenarios = legacyPositionReducerProductionBuyFillScenarios
export const recoverySellerMixedSellFillAccountingScenarios = legacyPositionReducerMixedSellFillAccountingScenarios
export const recoverySellerMixedSellPlanningScenarios = legacyPositionReducerMixedSellPlanningScenarios
