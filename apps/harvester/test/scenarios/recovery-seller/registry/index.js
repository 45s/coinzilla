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
const recoverySellerBuyAccountingScenarios = discoveredScenarioDefinitions.filter(
  ({ id }) => id.startsWith("RS-002-") && Number(id.slice("RS-002-".length)) <= 21,
)
if (recoverySellerBuyAccountingScenarios.length !== 21) {
  throw new Error(`Expected 21 discovered RS-002 BUY accounting cases; found ${recoverySellerBuyAccountingScenarios.length}.`)
}
const recoverySellerProductionBuyFillScenarios = discoveredScenarioDefinitions.filter(
  ({ id }) => id === "RS-002-022" || id === "RS-002-023",
)
if (recoverySellerProductionBuyFillScenarios.length !== 2) {
  throw new Error(`Expected two discovered production BUY Fill cases; found ${recoverySellerProductionBuyFillScenarios.length}.`)
}
const recoverySellerMixedSellFillAccountingScenarios = discoveredScenarioDefinitions.filter(({ id }) => id.startsWith("RS-006-"))
if (recoverySellerMixedSellFillAccountingScenarios.length !== 6) {
  throw new Error(`Expected six discovered RS-006 cases; found ${recoverySellerMixedSellFillAccountingScenarios.length}.`)
}
const RECOVERY_SELLER_RUNTIME_SCENARIOS = discoveredScenarioDefinitions.filter(
  ({ family }) => family === "RS-RUNTIME",
)
if (RECOVERY_SELLER_RUNTIME_SCENARIOS.length !== 23) {
  throw new Error(`Expected 23 discovered Recovery Seller runtime scenarios; found ${RECOVERY_SELLER_RUNTIME_SCENARIOS.length}.`)
}
const recoverySellerMixedSellPlanningScenarios = discoveredScenarioDefinitions.filter(
  ({ family }) => family === "RS-003",
)
if (recoverySellerMixedSellPlanningScenarios.length !== 11) {
  throw new Error(`Expected 11 discovered RS-003 mixed-SELL planning cases; found ${recoverySellerMixedSellPlanningScenarios.length}.`)
}
const recoverySellerSimpleCycleScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-005-016",
)
if (!recoverySellerSimpleCycleScenario) {
  throw new Error("The per-case RS-005-016 scenario folder was not discovered.")
}
const recoverySellerProfitabilityAllGatesScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-004-011",
)
if (!recoverySellerProfitabilityAllGatesScenario) {
  throw new Error("The per-case RS-004-011 scenario folder was not discovered.")
}
const recoverySellerStopAdmissionScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-009-001",
)
if (!recoverySellerStopAdmissionScenario) {
  throw new Error("The per-case RS-009-001 scenario folder was not discovered.")
}
const recoverySellerSharedMarketVolatilityScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-008-017",
)
if (!recoverySellerSharedMarketVolatilityScenario) {
  throw new Error("The per-case RS-008-017 scenario folder was not discovered.")
}
const recoverySellerSharedQuoteReservationScenario = discoveredScenarioDefinitions.find(
  ({ id }) => id === "RS-008-018",
)
if (!recoverySellerSharedQuoteReservationScenario) {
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
export { validateRecoverySellerScenarioRegistry } from "./validate-registry.js"

export {
  authorizationCustodyScenarios,
  recoverySellerBuyAccountingScenarios,
  recoverySellerProductionBuyFillScenarios,
  recoverySellerStopAdmissionScenario,
  recoverySellerSimpleCycleScenario,
  recoverySellerProfitabilityAllGatesScenario,
  recoverySellerSharedMarketVolatilityScenario,
  recoverySellerSharedQuoteReservationScenario,
  recoverySellerMixedSellPlanningScenarios,
  recoverySellerMixedSellFillAccountingScenarios,
  RECOVERY_SELLER_RUNTIME_SCENARIOS,
}

export const legacyPositionReducerScenarioRegistry = Object.freeze([
  ...discoveredScenarioDefinitions,
])
