import { RS_CONFIG_FIELD_IDS } from "./config-fields.js"
import { RS_DECISION_IDS } from "./decisions.js"
import { RS_DOMAIN_RULE_IDS } from "./domain-rules.js"
import { RS_INVARIANT_IDS } from "./invariants.js"
import { RS_CYCLE_STATE_IDS } from "./states.js"
import { RS_TRANSITION_IDS } from "./transitions.js"
import { discoverScenarioDefinitions } from "../../shared/discover-scenario-definitions.js"

const discoveredScenarioDefinitions = await discoverScenarioDefinitions({
  rootUrl: new URL("../", import.meta.url),
})
const authorizationCustodyScenarios = discoveredScenarioDefinitions.filter(
  ({ family }) => family === "RS-001",
)
if (authorizationCustodyScenarios.length !== 14) {
  throw new Error(`Expected 14 discovered RS-001 authorization/custody cases; found ${authorizationCustodyScenarios.length}.`)
}
const legacyPositionReducerBuyAccountingScenarios = discoveredScenarioDefinitions.filter(
  ({ id }) => id.startsWith("RS-002-") && Number(id.slice("RS-002-".length)) <= 21,
)
if (legacyPositionReducerBuyAccountingScenarios.length !== 21) {
  throw new Error(`Expected 21 discovered RS-002 BUY accounting cases; found ${legacyPositionReducerBuyAccountingScenarios.length}.`)
}
const legacyPositionReducerProductionBuyFillScenarios = discoveredScenarioDefinitions.filter(
  ({ id }) => id === "RS-002-022" || id === "RS-002-023",
)
if (legacyPositionReducerProductionBuyFillScenarios.length !== 2) {
  throw new Error(`Expected two discovered production BUY Fill cases; found ${legacyPositionReducerProductionBuyFillScenarios.length}.`)
}
const legacyPositionReducerMixedSellFillAccountingScenarios = discoveredScenarioDefinitions.filter(({ id }) => id.startsWith("RS-006-"))
if (legacyPositionReducerMixedSellFillAccountingScenarios.length !== 7) {
  throw new Error(`Expected seven discovered RS-006 cases; found ${legacyPositionReducerMixedSellFillAccountingScenarios.length}.`)
}
const LEGACY_POSITION_REDUCER_RUNTIME_SCENARIOS = discoveredScenarioDefinitions.filter(
  ({ family }) => family === "RS-RUNTIME",
)
if (LEGACY_POSITION_REDUCER_RUNTIME_SCENARIOS.length !== 26) {
  throw new Error(`Expected 26 discovered Legacy Position Reducer runtime scenarios; found ${LEGACY_POSITION_REDUCER_RUNTIME_SCENARIOS.length}.`)
}
const legacyPositionReducerMixedSellPlanningScenarios = discoveredScenarioDefinitions.filter(
  ({ family }) => family === "RS-003",
)
if (legacyPositionReducerMixedSellPlanningScenarios.length !== 12) {
  throw new Error(`Expected 12 discovered RS-003 mixed-SELL planning cases; found ${legacyPositionReducerMixedSellPlanningScenarios.length}.`)
}
const legacyPositionReducerSimpleCycleScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-005-016",
)
if (!legacyPositionReducerSimpleCycleScenario) {
  throw new Error("The per-case RS-005-016 scenario folder was not discovered.")
}
const legacyPositionReducerProfitabilityAllGatesScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-004-011",
)
if (!legacyPositionReducerProfitabilityAllGatesScenario) {
  throw new Error("The per-case RS-004-011 scenario folder was not discovered.")
}
const legacyPositionReducerStopAdmissionScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-009-001",
)
if (!legacyPositionReducerStopAdmissionScenario) {
  throw new Error("The per-case RS-009-001 scenario folder was not discovered.")
}
const legacyPositionReducerSharedMarketVolatilityScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-008-017",
)
if (!legacyPositionReducerSharedMarketVolatilityScenario) {
  throw new Error("The per-case RS-008-017 scenario folder was not discovered.")
}
const legacyPositionReducerSharedQuoteReservationScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-008-018",
)
if (!legacyPositionReducerSharedQuoteReservationScenario) {
  throw new Error("The per-case RS-008-018 scenario folder was not discovered.")
}

export {
  RS_CONFIG_FIELD_IDS,
  RS_DECISION_IDS,
  RS_DOMAIN_RULE_IDS,
  RS_INVARIANT_IDS,
  RS_CYCLE_STATE_IDS,
  RS_TRANSITION_IDS,
}
export { defineScenario } from "../../shared/define-scenario.js"
export { validateLegacyPositionReducerScenarioRegistry } from "./validate-registry.js"
export { validateLegacyPositionReducerScenarioRegistry as validateRecoverySellerScenarioRegistry } from "./validate-registry.js"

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
// Compatibility exports for existing scenario catalog consumers.
export const recoverySellerScenarioRegistry = legacyPositionReducerScenarioRegistry
export const recoverySellerMixedSellPlanningScenarios = legacyPositionReducerMixedSellPlanningScenarios

export const recoverySellerProductionBuyFillScenarios = legacyPositionReducerProductionBuyFillScenarios
export const recoverySellerBuyAccountingScenarios = legacyPositionReducerBuyAccountingScenarios
