import test from "node:test"
import assert from "node:assert/strict"
import {
  Asset,
  Market,
  Money,
  Quantity,
  TradingRules
} from "@coinzilla/entities"
import { createLegacyPositionReducerCycleState } from "./cycle-state.js"
import { evaluateLegacyPositionReducerSellDecision } from "./evaluate-sell-decision.js"
import {
  createLegacyPositionReducerStopDecision,
  createLegacyPositionReducerStopState,
  latchLegacyPositionReducerStop,
} from "./stop-decision.js"

const baseAsset = new Asset({
  id: "doge",
  code: "DOGE",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

const FILTER_DEFINITIONS = Object.freeze([
  {
    type: "PRICE_INCREMENT",
    kind: "MONEY",
    defaultAmount: "0.01",
    asset: quoteAsset,
  },
  {
    type: "QUANTITY_INCREMENT",
    kind: "QUANTITY",
    defaultAmount: "0.01",
    asset: baseAsset,
  },
  {
    type: "MIN_QUANTITY",
    kind: "QUANTITY",
    defaultAmount: "0.01",
    asset: baseAsset,
  },
  {
    type: "MIN_NOTIONAL",
    kind: "MONEY",
    defaultAmount: "5",
    asset: quoteAsset,
  },
  {
    type: "MAX_QUANTITY",
    kind: "QUANTITY",
    defaultAmount: "100",
    asset: baseAsset,
  },
  {
    type: "MAX_NOTIONAL",
    kind: "MONEY",
    defaultAmount: "1000",
    asset: quoteAsset,
  },
  {
    type: "MIN_PRICE",
    kind: "MONEY",
    defaultAmount: "0.01",
    asset: quoteAsset,
  },
  {
    type: "MAX_PRICE",
    kind: "MONEY",
    defaultAmount: "100",
    asset: quoteAsset,
  },
])

function createFilterConstraint({
  type,
  kind,
  amount,
  asset
}) {
  const value = kind === "MONEY"
    ? new Money({
      amount,
      asset,
    })
    : new Quantity({
      amount,
      asset,
    })
  return Object.freeze({
    type,
    status: "SUPPORTED",
    value,
  })
}

function createTradingRules({
  marketOverride = market,
  minimumPrice = "0.01",
  maximumPrice = "100",
  minimumQuantity = "0.01",
  maximumQuantity = "100",
  minimumNotional = "5",
  maximumNotional = "1000",
  missingFilter,
  supportedOrderTypes = ["LIMIT_MAKER", "LIMIT"],
} = {}) {
  const amounts = {
    MIN_PRICE: minimumPrice,
    MAX_PRICE: maximumPrice,
    MIN_QUANTITY: minimumQuantity,
    MAX_QUANTITY: maximumQuantity,
    MIN_NOTIONAL: minimumNotional,
    MAX_NOTIONAL: maximumNotional,
  }
  const constraints = FILTER_DEFINITIONS
    .filter(({ type }) => type !== missingFilter)
    .map((filter) => createFilterConstraint({
      ...filter,
      amount: amounts[filter.type] ?? filter.defaultAmount,
    }))
  return {
    market: marketOverride,
    supportedOrderTypes,
    tradingRules: new TradingRules({
      market: marketOverride,
      constraints,
    }),
  }
}

const validInput = {
  pairConfig: {
    minProfit: 0.01,
    fees: {
      makerRate: "0",
      takerRate: "0.00075"
    },
  },
  marketMetadata: createTradingRules(),
  cycleState: createLegacyPositionReducerCycleState({
    cycleId: "cycle-1",
    positionId: "position-1",
  }),
  stopState: createLegacyPositionReducerStopState(),
  planInput: {
    recoveryQuantity: "1",
    configuredLegacyQuantity: "0.01",
    legacyRemainingQuantity: "0",
    verifiedUnreservedLegacyQuantity: "0",
    recoveryCostBasis: "10",
    legacyAverageCost: "0",
    minProfit: "0.01",
    thirdAssetFeeQuoteValue: "0",
  },
}

test("preserves a named SELL policy failure when normalized trading rules are missing", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    marketMetadata: {
      ...validInput.marketMetadata,
      tradingRules: undefined,
    },
  })

  assert.equal(result.stopState.status, "STOPPED")
  assert.equal(result.decision.outcome, "BLOCK")
  assert.equal(result.failure.name, "LegacyPositionReducerSellPolicyEvaluationError")
  assert.equal(result.failure.code, "HARVESTER_LPR_SELL_POLICY_EVALUATION_FAILED")
  assert.equal(result.failure.cause.name, "LegacyPositionReducerSellPolicyTradingRulesUnavailableError")
  assert.equal(result.failure.cause.code, "HARVESTER_LPR_SELL_POLICY_TRADING_RULES_UNAVAILABLE")
  assert.match(result.failure.cause.message, /normalized tradingRules\.constraints/)
})

test("selects post-only SELL and maker fee reserve when makerRate is zero", () => {
  const result = evaluateLegacyPositionReducerSellDecision(validInput)

  assert.equal(result.decision.outcome, "SUBMIT",
    "A valid recovery SELL with available post-only support must produce one eligible intent.")
  assert.equal(result.orderIntent.type, "LIMIT_MAKER",
    "A zero configured makerRate must select the Conservative post-only order type.")
  assert.equal(result.orderIntent.quoteFeeRate, "0",
    "A post-only SELL must reserve the configured maker fee, including a zero maker fee.")
  assert.equal(result.orderIntent.baseFeeRate, "0",
    "Base-fee quantity planning must use the same configured maker reserve for a post-only SELL.")
})

test("selects ordinary LIMIT and the higher configured fee when makerRate is non-zero", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    pairConfig: {
      minProfit: 0.01,
      fees: {
        makerRate: "0.00075",
        takerRate: "0.002"
      },
    },
    planInput: validInput.planInput,
  })

  assert.equal(result.decision.outcome, "SUBMIT",
    "A valid ordinary LIMIT recovery SELL must remain eligible when all filters pass.")
  assert.equal(result.orderIntent.type, "LIMIT",
    "A non-zero makerPercent must select ordinary LIMIT exactly as Conservative does.")
  assert.equal(result.orderIntent.quoteFeeRate, "0.002",
    "An ordinary LIMIT SELL must reserve the higher configured maker/taker fee.")
  assert.equal(result.orderIntent.baseFeeRate, "0",
    "A Binance Spot SELL receives quote asset, so the fee reserve must not be duplicated as a base-asset debit.")
  assert.equal(result.orderIntent.feeAsset, "QUOTE",
    "Binance Spot SELL commission policy must be explicit at the order-intent boundary.")
})

test("supports an explicitly configured base-asset SELL commission reserve", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    pairConfig: {
      ...validInput.pairConfig,
      fees: {
        makerRate: "0.01",
        takerRate: "0.01"
      },
      sellFeeAsset: "BASE",
    },
    planInput: {
      ...validInput.planInput,
      recoveryQuantity: "1.01",
      recoveryCostBasis: "10.1",
    },
  })

  assert.equal(result.decision.outcome, "SUBMIT",
    "A valid explicit base-fee policy must remain supported when verified inventory can cover its fee reserve.")
  assert.equal(result.orderIntent.quoteFeeRate, "0",
    "Base-denominated SELL commission must not also be reserved in quote.")
  assert.equal(result.orderIntent.baseFeeRate, "0.01",
    "The explicit base-fee policy must reserve the configured fee against base inventory.")
  assert.equal(result.orderIntent.feeAsset, "BASE",
    "The selected commission asset policy must remain visible on the intent.")
})

test("honors an explicit quote-asset SELL commission policy for non-Binance venues", () => {
  const bitunixMarket = new Market({
    venue: "bitunix",
    symbol: "DOGEUSDT",
    baseAsset,
    quoteAsset,
  })
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    marketMetadata: createTradingRules({
      marketOverride: bitunixMarket,
    }),
    pairConfig: {
      ...validInput.pairConfig,
      fees: {
        makerRate: "0.001",
        takerRate: "0.002"
      },
      sellFeeAsset: "QUOTE",
    },
  })

  assert.equal(result.decision.outcome, "SUBMIT",
    "An explicitly configured venue fee policy must allow a valid SELL.")
  assert.equal(result.orderIntent.feeAsset, "QUOTE",
    "The configured commission asset must be preserved in the SELL intent.")
  assert.equal(result.orderIntent.quoteFeeRate, "0.002",
    "The selected maker/taker reserve must apply to quote only.")
  assert.equal(result.orderIntent.baseFeeRate, "0",
    "The same percentage must not be duplicated as a base debit.")
})

test("requires an explicit SELL commission asset policy for non-Binance venues", () => {
  const bitunixMarket = new Market({
    venue: "bitunix",
    symbol: "DOGEUSDT",
    baseAsset,
    quoteAsset,
  })
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    marketMetadata: createTradingRules({ marketOverride: bitunixMarket }),
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "Unknown venue fee semantics must not silently reuse Binance or double-reserve base and quote fees.")
  assert.equal(result.stopState.status, "STOPPED",
    "An unknown SELL fee-asset policy must latch the global fail-closed STOP.")
  assert.equal(result.orderIntent, undefined,
    "No SELL intent may be returned until the venue's commission asset policy is explicit.")
  assert.match(result.decision.explanation, /configure sellFeeAsset/,
    "The blocker must tell operators which explicit policy is required.")
})

test("fails closed when a third-asset SELL commission has no quote valuation", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    pairConfig: {
      ...validInput.pairConfig,
      sellFeeAsset: "THIRD",
    },
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "Third-asset commission without a quote valuation must fail closed.")
  assert.equal(result.orderIntent, undefined,
    "An unvalued third-asset fee must never produce a SELL intent.")
  assert.match(result.decision.explanation, /third-asset SELL commission valuation has no approved authoritative quote source/i,
    "Third-asset fees must remain blocked until an authoritative quote valuation source is approved.")
})

test("latches global STOP instead of submitting a SELL that violates MIN_NOTIONAL", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    marketMetadata: createTradingRules({ minimumNotional: "20" }),
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "An exchange-filter violation must block the proposed SELL rather than adjust or split it.")
  assert.equal(result.stopState.status, "STOPPED",
    "An exchange-filter violation must latch the global sticky LPR STOP state.")
  assert.equal(result.orderIntent, undefined,
    "No executable SELL intent may escape an exchange-filter violation.")
})

test("latches global STOP when the exchange does not support the configured SELL order type", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    marketMetadata: createTradingRules({ supportedOrderTypes: ["LIMIT"] }),
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "An unsupported required order type must block the LPR SELL policy.")
  assert.equal(result.stopState.status, "STOPPED",
    "An unsupported order type is an uncovered exchange condition and must latch STOP.")
  assert.equal(result.orderIntent, undefined,
    "The policy must not return a SELL intent for an unsupported order type.")
})

test("blocks a second SELL lifecycle without creating another order intent", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    cycleState: Object.freeze({
      ...validInput.cycleState,
      status: "SELL_SUBMITTED",
      sellOrderIdentity: Object.freeze({ clientOrderId: "h-existing" }),
    }),
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "A cycle with its sole SELL already submitted must not produce a second SELL.")
  assert.equal(result.stopState.status, "STOPPED",
    "A second SELL attempt is an unsupported lifecycle transition and must latch STOP.")
  assert.equal(result.orderIntent, undefined,
    "A second SELL intent must never be returned for the same recovery cycle.")
})

test("latches STOP for every supported minimum and maximum SELL filter violation", () => {
  const scenarios = [
    {
      filter: "MIN_PRICE",
      metadata: createTradingRules({ minimumPrice: "11" }),
    },
    {
      filter: "MAX_PRICE",
      metadata: createTradingRules({ maximumPrice: "10" }),
    },
    {
      filter: "MIN_QUANTITY",
      metadata: createTradingRules({ minimumQuantity: "2" }),
    },
    {
      filter: "MAX_QUANTITY",
      metadata: createTradingRules({ maximumQuantity: "0.5" }),
    },
    {
      filter: "MIN_NOTIONAL",
      metadata: createTradingRules({ minimumNotional: "20" }),
    },
    {
      filter: "MAX_NOTIONAL",
      metadata: createTradingRules({ maximumNotional: "5" }),
    },
  ]

  for (const scenario of scenarios) {
    const result = evaluateLegacyPositionReducerSellDecision({
      ...validInput,
      marketMetadata: scenario.metadata,
    })

    assert.equal(result.decision.outcome, "BLOCK",
      `A ${scenario.filter} violation must block the SELL without adjusting its quantity or price.`)
    assert.equal(result.stopState.status, "STOPPED",
      `A ${scenario.filter} violation must latch the global sticky STOP.`)
    assert.equal(result.orderIntent, undefined,
      `A ${scenario.filter} violation must not return an executable SELL intent.`)
  }
})

test("latches STOP when a required exchange filter is unavailable", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    marketMetadata: createTradingRules({ missingFilter: "MIN_NOTIONAL" }),
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "A missing required exchange filter must block SELL planning.")
  assert.equal(result.stopState.status, "STOPPED",
    "Missing authoritative exchange constraints must latch the global STOP.")
  assert.equal(result.orderIntent, undefined,
    "The evaluator must not return an order intent without every required filter.")
})

test("latches STOP when the configured SELL fee asset is THIRD without an authoritative valuation source", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    pairConfig: {
      ...validInput.pairConfig,
      sellFeeAsset: "THIRD",
    },
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "An explicitly selected third-asset fee policy must fail closed before SELL authorization.")
  assert.equal(result.stopState.status, "STOPPED",
    "Unsupported third-asset commission valuation must latch the global STOP.")
  assert.equal(result.orderIntent, undefined,
    "The evaluator must not submit a SELL with an unvalued third-asset commission.")
})

test("uses the existing per-pair minProfit instead of a separate planner value", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    planInput: {
      ...validInput.planInput,
      minProfit: "99",
    },
  })

  assert.equal(result.decision.outcome, "SUBMIT",
    "The existing pair configuration must remain the sole source of the LPR profit target.")
  assert.equal(result.orderIntent.price, "10.01",
    "The SELL target must use the pair's 0.01 minProfit, not an independent planner threshold.")
})

test("latches STOP when the existing pair minProfit is below the Conservative minimum", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    pairConfig: {
      ...validInput.pairConfig,
      minProfit: 0.009,
    },
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "A pair minProfit below 0.01 must fail closed at the LPR policy boundary.")
  assert.equal(result.stopState.status, "STOPPED",
    "An invalid configured pair minProfit must latch the global LPR STOP.")
  assert.equal(result.orderIntent, undefined,
    "An invalid configured pair minProfit must never produce a SELL intent.")
})

test("allows an otherwise eligible first recovery SELL while STOP blocks new BUY spending", () => {
  const stopState = latchLegacyPositionReducerStop({
    state: createLegacyPositionReducerStopState(),
    decision: createLegacyPositionReducerStopDecision({
      explanation: "STOP blocks additional BUY spending only.",
    }),
  })
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    stopState,
  })

  assert.equal(stopState.status, "STOPPED",
    "The BUY-admission STOP must remain latched while evaluating the eligible recovery SELL.")
  assert.equal(result.decision.outcome, "SUBMIT",
    "An eligible first recovery SELL must remain available while STOP blocks additional BUY spending.")
  assert.equal(result.stopState.status, "STOPPED",
    "The eligible SELL must not clear or weaken the latched STOP.")
  assert.equal(result.orderIntent.side, "SELL",
    "The submitted intent must be a recovery SELL, never a new BUY action.")
})

test("latches STOP when the recovery cycle state is malformed", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    cycleState: Object.freeze({
      status: "ACCUMULATING",
    }),
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "Malformed cycle state must fail closed instead of escaping the policy boundary.")
  assert.equal(result.stopState.status, "STOPPED",
    "Malformed cycle state must latch the global LPR STOP.")
  assert.equal(result.orderIntent, undefined,
    "Malformed cycle state must never produce an executable SELL intent.")
})

test("latches STOP when configured maker or taker fractional rates are invalid", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    pairConfig: {
      ...validInput.pairConfig,
      fees: {
        ...validInput.pairConfig.fees,
        makerRate: "-0.001"
      },
    },
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "Invalid configured fractional fee rates must fail closed at the SELL policy boundary.")
  assert.equal(result.stopState.status, "STOPPED",
    "Invalid configured fractional fee rates must latch the global LPR STOP.")
  assert.equal(result.orderIntent, undefined,
    "Invalid configured fractional fee rates must never produce a SELL intent.")
})

test("latches STOP when pair fee rates or minProfit violate their validated types", () => {
  const invalidPairConfigs = [
    {
      ...validInput.pairConfig,
      fees: {
        ...validInput.pairConfig.fees,
        makerRate: 0,
      },
    },
    {
      ...validInput.pairConfig,
      fees: {
        ...validInput.pairConfig.fees,
        takerRate: "not-a-decimal",
      },
    },
    {
      ...validInput.pairConfig,
      minProfit: "0.01",
    },
  ]

  for (const pairConfig of invalidPairConfigs) {
    const result = evaluateLegacyPositionReducerSellDecision({
      ...validInput,
      pairConfig,
    })

    assert.equal(result.decision.outcome, "BLOCK",
      "Pair policy values must be finite numbers from the validated app configuration.")
    assert.equal(result.stopState.status, "STOPPED",
      "A non-numeric pair policy value must latch the global LPR STOP.")
    assert.equal(result.orderIntent, undefined,
      "A non-numeric pair policy value must never produce a SELL intent.")
  }
})


test("fails closed when a third-asset SELL fee has only an unverified quote amount", () => {
  const result = evaluateLegacyPositionReducerSellDecision({
    ...validInput,
    pairConfig: {
      ...validInput.pairConfig,
      sellFeeAsset: "THIRD",
    },
    planInput: {
      ...validInput.planInput,
      thirdAssetFeeQuoteValue: "0.05",
    },
  })

  assert.equal(result.decision.outcome, "BLOCK",
    "A positive quote amount without an approved authoritative valuation source must not authorize a third-asset SELL.")
  assert.equal(result.stopState.status, "STOPPED",
    "An unverified third-asset commission valuation must latch the fail-closed LPR STOP.")
  assert.equal(result.orderIntent, undefined,
    "No SELL intent may be created from an unverified third-asset commission quote amount.")
  assert.match(result.decision.explanation, /third-asset SELL commission valuation has no approved authoritative quote source/i,
    "The STOP explanation must identify the missing authoritative third-asset valuation source.")
})
