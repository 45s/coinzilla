export const BASE_SELL_DECISION_INPUT = Object.freeze({
  pairConfig: Object.freeze({
    minProfit: 0.01,
    makerPercent: 0.1,
    takerPercent: 0.1,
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

export const SELL_DECISION_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [
    "pairConfig",
    "marketMetadata",
    "cycleState",
    "stopState",
    "planInput",
  ],
  additionalProperties: false,
  properties: Object.freeze({
    pairConfig: Object.freeze({ type: "object" }),
    marketMetadata: Object.freeze({ type: "object" }),
    cycleState: Object.freeze({ type: "object" }),
    stopState: Object.freeze({ type: "object" }),
    planInput: Object.freeze({ type: "object" }),
  }),
})

export const SELL_DECISION_CASES_SCHEMA = Object.freeze({
  type: "object",
  required: ["cases"],
  additionalProperties: false,
  properties: Object.freeze({
    cases: Object.freeze({
      type: "array",
      items: Object.freeze({ type: "object" }),
    }),
  }),
})

export const EXPECTED_SUBMIT_DECISION = Object.freeze({
  outcome: "SUBMIT",
  reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
  explanation: "The single mixed SELL passes all profitability and supported exchange-filter requirements",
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
  legacyRequiredNetQuoteProceeds: "20.2",
  combinedRequiredNetQuoteProceeds: "10.21",
  requiredNetQuoteProceeds: "20.2",
  legacyCostBasis: "0.2",
  grossQuoteProceeds: "20.2",
  price: "20",
})

export const EXPECTED_PLAN_THIRD_FEE = Object.freeze({
  ...EXPECTED_PLAN_ZERO_FEE,
  grossQuoteProceeds: "20.25",
  price: "20.05",
})

export const EXPECTED_PLAN_QUOTE_FEE = Object.freeze({
  ...EXPECTED_PLAN_ZERO_FEE,
  grossQuoteProceeds: "20.240480961923847695390781563126252506",
  price: "20.05",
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
  recoveryRequiredNetQuoteProceeds: "10.020010010010010010010010010010010011",
  legacyRequiredNetQuoteProceeds: "20.02",
  combinedRequiredNetQuoteProceeds: "10.03",
  requiredNetQuoteProceeds: "20.02",
  legacyCostBasis: "0.02",
  grossQuoteProceeds: "20.02",
  price: "20.05",
})

export const EXPECTED_THIRD_FEE_ORDER_INTENT = Object.freeze({
  side: "SELL",
  type: "LIMIT",
  price: "20.05",
  quantity: "1.01",
  quoteFeeRate: "0",
  baseFeeRate: "0",
  feeAsset: "THIRD",
  reservedRole: "MAKER",
  plan: EXPECTED_PLAN_THIRD_FEE,
})

export const EXPECTED_QUOTE_FEE_ORDER_INTENT = Object.freeze({
  side: "SELL",
  type: "LIMIT",
  price: "20.05",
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
  price: "20.05",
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
  price: "20",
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
    explanation,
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

export const EXPECTED_QUOTE_FEE_MAKER_ROLE_ORDER_INTENT = Object.freeze({
  ...EXPECTED_QUOTE_FEE_ORDER_INTENT,
  reservedRole: "MAKER",
})
