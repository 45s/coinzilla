import { defineScenario } from "../../../shared/define-scenario.js"
import { createSellPlanScenario, commonInput, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createSellPlanScenario({
    id: "RS-003-003",
    name: "exhausted legacy inventory produces a recovery-only SELL plan",
    input: {
      ...commonInput,
      legacyRemainingQuantity: "0",
      verifiedUnreservedLegacyQuantity: "0",
      quantityStepSize: "0.01",
    },
    expected: {
      recoveryQuantity: "1",
      legacyQuantity: "0",
      quantity: "1",
      recoverySellQuantity: "1",
      legacySellQuantity: "0",
      recoveryRequiredNetQuoteProceeds: "10.01",
      legacyRequiredNetQuoteProceeds: "0",
      combinedRequiredNetQuoteProceeds: "10.01",
      requiredNetQuoteProceeds: "10.01",
      price: "10.01",
    },
    rules: ["RS_LEGACY_EXHAUSTION", "RS_SELL_ADDITIVE_LEGACY_SLICE"],
  })))
