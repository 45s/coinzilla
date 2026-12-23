import { defineScenario } from "../../../shared/define-scenario.js"
import { createSellPlanScenario, commonInput, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createSellPlanScenario({
    id: "RS-003-002",
    name: "the mixed SELL uses only the smaller authorized legacy remainder",
    input: {
      ...commonInput,
      legacyRemainingQuantity: "0.005",
      verifiedUnreservedLegacyQuantity: "0.005",
      quantityStepSize: "0.001",
    },
    expected: {
      recoveryQuantity: "1",
      legacyQuantity: "0.005",
      quantity: "1.005",
      recoverySellQuantity: "1",
      legacySellQuantity: "0.005",
      recoveryRequiredNetQuoteProceeds: "10.06005",
      legacyRequiredNetQuoteProceeds: "20.1",
      combinedRequiredNetQuoteProceeds: "10.11",
      requiredNetQuoteProceeds: "10.11",
      price: "10.06",
    },
    rules: [
      "RS_SELL_ADDITIVE_LEGACY_SLICE",
      "RS_SELL_VERIFIED_UNRESERVED_QUANTITY",
      "RS_PROFIT_RECOVERY_MINIMUM",
      "RS_PROFIT_LEGACY_COST_INCLUDED_IN_COMBINED",
      "RS_PROFIT_COMBINED_MINIMUM",
    ],
  })))
