export const BASE_SELL_DECISION_INPUT = Object.freeze({
  pairConfig: Object.freeze({
    minProfit: 0.01,
    fees: Object.freeze({
      makerRate: "0.001",
      takerRate: "0.001",
    }),
    sellFeeAsset: "QUOTE",
  }),
  marketMetadata: Object.freeze({
    market: Object.freeze({
      id: "binance:FIXTUREUSDT",
      venue: "binance",
      symbol: "FIXTUREUSDT",
    }),
    supportedOrderTypes: Object.freeze([
      "LIMIT",
      "LIMIT_MAKER",
    ]),
    tradingRules: Object.freeze({
      market: Object.freeze({
        id: "binance:FIXTUREUSDT",
      }),
      constraints: Object.freeze([
        Object.freeze({
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "0.01" }),
        }),
        Object.freeze({
          type: "QUANTITY_INCREMENT",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "0.01" }),
        }),
        Object.freeze({
          type: "MIN_QUANTITY",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "0.01" }),
        }),
        Object.freeze({
          type: "MIN_NOTIONAL",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "1" }),
        }),
      ]),
    }),
  }),
  cycleState: Object.freeze({
    cycleId: "fixture-cycle-001",
    positionId: "fixture-position-001",
    status: "ACCUMULATING",
    sellOrderIdentity: null,
    terminalOrderStatus: null,
    terminalReconciled: false,
    profitabilityEligible: null,
  }),
  stopState: Object.freeze({
    status: "CLEAR",
    decision: null,
  }),
  planInput: Object.freeze({
    recoveryQuantity: "1",
    configuredLegacyQuantity: "0.01",
    legacyRemainingQuantity: "0.01",
    verifiedUnreservedLegacyQuantity: "0.01",
    recoveryCostBasis: "10",
    legacyAverageCost: "20",
    minProfit: "0.01",
    quoteFeeRate: "0",
    baseFeeRate: "0",
    thirdAssetFeeQuoteValue: "0",
    priceTickSize: "0.01",
    quantityStepSize: "0.01",
  }),
})

// All domain inputs are fixed Given fixtures. The external scenario input
// is intentionally empty; the HSR executor reads and validates the nested Given.
export const SELL_DECISION_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  additionalProperties: false,
  properties: Object.freeze({}),
})

export const SELL_DECISION_CASES_SCHEMA = SELL_DECISION_INPUT_SCHEMA

export const EXPECTED_SUBMIT_DECISION = Object.freeze({
  outcome: "SUBMIT",
  reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
  explanation: "REASON: The single mixed SELL passes all profitability and supported exchange-filter requirements",
})

export const EXPECTED_PLAN_ZERO_FEE = Object.freeze({
  recoveryQuantity: "1",
  legacyQuantity: "0.01",
  quantity: "1.01",
  baseFeeQuantity: "0",
  baseDebitQuantity: "1.01",
  recoverySellQuantity: "1",
  legacySellQuantity: "0.01",
  recoveryBaseFeeQuantity: "0",
  legacyBaseFeeQuantity: "0",
  recoveryBaseDebitQuantity: "1",
  legacyBaseDebitQuantity: "0.01",
  recoveryRequiredNetQuoteProceeds: "10.1101",
  legacyRequiredNetQuoteProceeds: "0.2",
  combinedRequiredNetQuoteProceeds: "10.21",
  requiredNetQuoteProceeds: "10.21",
  legacyCostBasis: "0.2",
  grossQuoteProceeds: "10.21",
  price: "10.11",
})

export const EXPECTED_PLAN_QUOTE_FEE = Object.freeze({
  ...EXPECTED_PLAN_ZERO_FEE,
  grossQuoteProceeds: "10.230460921843687374749498997995991984",
  price: "10.13",
})

export const EXPECTED_PLAN_BASE_FEE = Object.freeze({
  recoveryQuantity: "1",
  legacyQuantity: "0.001",
  quantity: "1",
  baseFeeQuantity: "0.001",
  baseDebitQuantity: "1.001",
  recoverySellQuantity: "0.999000999000999000999000999000999001",
  legacySellQuantity: "0.000999000999000999000999000999000999",
  recoveryBaseFeeQuantity: "0.000999000999000999000999000999000999",
  legacyBaseFeeQuantity: "0.000000999000999000999000999000999001",
  recoveryBaseDebitQuantity: "1",
  legacyBaseDebitQuantity: "0.001",
  recoveryRequiredNetQuoteProceeds: "10.02001",
  legacyRequiredNetQuoteProceeds: "0.02",
  combinedRequiredNetQuoteProceeds: "10.03",
  requiredNetQuoteProceeds: "10.03",
  legacyCostBasis: "0.02",
  grossQuoteProceeds: "10.03",
  price: "10.05",
})

export const EXPECTED_QUOTE_FEE_ORDER_INTENT = Object.freeze({
  side: "SELL",
  type: "LIMIT",
  price: "10.13",
  quantity: "1.01",
  quoteFeeRate: "0.002",
  baseFeeRate: "0",
  feeAsset: "QUOTE",
  reservedRole: "TAKER",
  plan: EXPECTED_PLAN_QUOTE_FEE,
})

export const EXPECTED_BASE_FEE_ORDER_INTENT = Object.freeze({
  side: "SELL",
  type: "LIMIT",
  price: "10.05",
  quantity: "1",
  quoteFeeRate: "0",
  baseFeeRate: "0.001",
  feeAsset: "BASE",
  reservedRole: "MAKER",
  plan: EXPECTED_PLAN_BASE_FEE,
})

export const EXPECTED_ZERO_FEE_LIMIT_MAKER_ORDER_INTENT = Object.freeze({
  side: "SELL",
  type: "LIMIT_MAKER",
  price: "10.11",
  quantity: "1.01",
  quoteFeeRate: "0",
  baseFeeRate: "0",
  feeAsset: "QUOTE",
  reservedRole: "MAKER",
  plan: EXPECTED_PLAN_ZERO_FEE,
})

export function createExpectedSellDecisionStopResult(explanation) {
  const decision = Object.freeze({
    outcome: "BLOCK",
    reasonCode: "UNEXPECTED_OR_UNMODELED_CONDITION",
    explanation: typeof explanation === "string" && explanation.startsWith("REASON: ")
      ? explanation
      : `REASON: ${explanation}`,
    blocksNewTradingActions: true,
    reconciliationRequired: true,
    operatorReviewRequired: true,
    sticky: true,
  })
  return Object.freeze({
    stopState: "STOPPED",
    decision,
    orderIntent: null,
  })
}

export const EXPECTED_UNVERIFIED_THIRD_FEE_STOP = createExpectedSellDecisionStopResult(
  "Legacy Position Reducer fee policy validation failed: Third-asset SELL commission valuation has no approved authoritative quote source; no SELL may be submitted",
)

export const EXPECTED_QUOTE_FEE_MAKER_ROLE_ORDER_INTENT = Object.freeze({
  ...EXPECTED_QUOTE_FEE_ORDER_INTENT,
  reservedRole: "MAKER",
})
