import { defineScenario } from "../../../shared/define-scenario.js"
import { createSellPlanScenario, commonInput, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createSellPlanScenario({
    id: "RS-003-001",
    name: "the mixed SELL adds the authorized legacy slice to canonical recovery inventory",
    input: {
      ...commonInput,
      legacyRemainingQuantity: "0.01",
      verifiedUnreservedLegacyQuantity: "0.01",
      quantityStepSize: "0.01",
    },
    expected: {
      recoveryQuantity: "1",
      legacyQuantity: "0.01",
      quantity: "1.01",
      recoverySellQuantity: "1",
      legacySellQuantity: "0.01",
      recoveryRequiredNetQuoteProceeds: "10.1101",
      legacyRequiredNetQuoteProceeds: "20.2",
      combinedRequiredNetQuoteProceeds: "10.21",
      requiredNetQuoteProceeds: "10.21",
      price: "10.11",
    },
    rules: [
      "RS_SELL_ADDITIVE_LEGACY_SLICE",
      "RS_SELL_VERIFIED_UNRESERVED_QUANTITY",
      "RS_PROFIT_RECOVERY_MINIMUM",
      "RS_PROFIT_LEGACY_COST_INCLUDED_IN_COMBINED",
      "RS_PROFIT_COMBINED_MINIMUM",
    ],
  })))
