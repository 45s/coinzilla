import assert from "node:assert/strict"
import test from "node:test"
import { sanitizeOrderDiagnosticRecord } from "./sanitize-order-diagnostic.js"

const sensitiveRecord = {
  message: "LPR_ORDER_TRACE broker.submission.result",
  symbol: "ADAUSDT",
  order: {
    clientOrderId: "client-123",
    brokerOrderId: 456,
    side: "SELL",
    status: "NEW",
    price: "0.4567",
    quantity: "12.34",
    apiKey: "must-not-appear",
    request: {
      signature: "must-not-appear",
    },
  },
  ownership: {
    strategyId: "legacy-position-reducer",
    positionId: "position-123",
    accountId: "must-not-appear",
    raw: {
      token: "must-not-appear",
    },
  },
  result: {
    ok: false,
    errors: [
      {
        name: "BrokerError",
        code: "BROKER_REJECTED",
        message: "private provider response must-not-appear",
        response: {
          apiSecret: "must-not-appear",
        },
      },
    ],
    data: {
      durable: true,
      submittedOrders: [
        {
          brokerOrderId: 456,
          apiKey: "must-not-appear",
        },
      ],
      brokerPayload: {
        token: "must-not-appear",
      },
    },
  },
  brokerRequest: {
    apiKey: "must-not-appear",
  },
}

const expectedSafeRecord = {
  message: "LPR_ORDER_TRACE broker.submission.result",
  symbol: "ADAUSDT",
  order: {
    clientOrderId: "client-123",
    brokerOrderId: 456,
    side: "SELL",
    status: "NEW",
    price: "0.4567",
    quantity: "12.34",
  },
  ownership: {
    strategyId: "legacy-position-reducer",
    positionId: "position-123",
  },
  result: {
    ok: false,
    errors: [
      {
        name: "BrokerError",
        code: "BROKER_REJECTED",
      },
    ],
    data: {
      durable: true,
    },
    submittedOrdersCount: 1,
  },
}

test("keeps only bounded order, ownership and result facts", () => {
  const sanitized = sanitizeOrderDiagnosticRecord(sensitiveRecord)

  assert.deepEqual(sanitized, expectedSafeRecord,
    "Diagnostics retain actionable order identity but exclude arbitrary provider and account payloads.")
})

test("bounds diagnostic arrays and rejects unsafe reason text", () => {
  const sanitized = sanitizeOrderDiagnosticRecord({
    message: "LPR_ORDER_TRACE order_event.received",
    reason: "apiKey=must-not-appear",
    errors: [
      {
        name: "RangeError",
        code: "INVALID_MARKET_PRICE",
        message: "free-form error text must not be copied",
      },
    ],
    activeOrders: Array(12).fill({
      clientOrderId: "client",
      side: "SELL",
      status: "NEW",
      rawPayload: {
        token: "must-not-appear",
      },
    }),
    errorCodes: Array(12).fill("ERROR_CODE"),
  })

  assert.equal(sanitized.reason, undefined,
    "Reason text containing credential material must be rejected.")
  assert.deepEqual(sanitized.errors, [
    {
      name: "RangeError",
      code: "INVALID_MARKET_PRICE",
    },
  ], "Top-level error summaries retain only stable error identity and code.")
  assert.equal(sanitized.activeOrderCount, 12,
    "The diagnostic must preserve the total active-order count.")
  assert.equal(sanitized.activeOrders.length, 10,
    "Nested order details must be bounded to ten entries.")
  assert.equal(sanitized.errorCodes.length, 10,
    "Error-code arrays must be bounded to ten entries.")
  assert.equal(sanitized.activeOrders[0].rawPayload, undefined,
    "Nested broker payloads must be excluded from active-order diagnostics.")

  const unsafe = sanitizeOrderDiagnosticRecord({
    message: "provider returned private account details",
    price: "not-a-decimal",
  })
  assert.equal(unsafe.message, undefined,
    "Only stable LPR trace message identifiers may be emitted.")
  assert.equal(unsafe.price, undefined,
    "Malformed decimal values must not be emitted as financial facts.")
})

const nestedDiagnosticRecord = {
  message: "LPR_ORDER_TRACE sell_decision.input",
  decision: "SELL",
  marketPrice: {
    symbol: "ADAUSDT",
    price: "0.4567",
    apiKey: "must-not-appear",
  },
  pairConfig: {
    minProfit: "0.03",
    privateSetting: "must-not-appear",
  },
  marketMetadata: {
    symbol: "ADAUSDT",
    marketId: "binance:ADAUSDT",
    tickSize: "0.0001",
    apiKey: "must-not-appear",
  },
  sellDecision: {
    outcome: "SUBMIT",
    reasonCode: "PROFITABLE",
  },
  orderIntent: {
    side: "SELL",
    type: "LIMIT",
    quantity: "1.25",
    plannedPrice: "0.5",
    apiKey: "must-not-appear",
  },
  plan: {
    price: "0.5",
    quantity: "1.25",
    minProfit: "0.03",
    privateField: "must-not-appear",
  },
  classification: {
    kind: "BUY_FILL",
    reasonCode: "FILLED",
    executedQuantity: "1.25",
    rawPayload: "must-not-appear",
  },
  gates: {
    hasBlockingActiveOrders: false,
    partiallyFilledRecoveryBuyCount: 1,
    cycleAccumulating: true,
    secret: "must-not-appear",
  },
}

const expectedNestedDiagnosticRecord = {
  message: "LPR_ORDER_TRACE sell_decision.input",
  decision: "SELL",
  marketPrice: {
    symbol: "ADAUSDT",
    price: "0.4567",
  },
  pairConfig: {
    minProfit: "0.03",
  },
  marketMetadata: {
    symbol: "ADAUSDT",
    marketId: "binance:ADAUSDT",
    tickSize: "0.0001",
  },
  sellDecision: {
    outcome: "SUBMIT",
    reasonCode: "PROFITABLE",
  },
  orderIntent: {
    side: "SELL",
    type: "LIMIT",
    quantity: "1.25",
    plannedPrice: "0.5",
  },
  plan: {
    price: "0.5",
    quantity: "1.25",
    minProfit: "0.03",
  },
  classification: {
    kind: "BUY_FILL",
    reasonCode: "FILLED",
    executedQuantity: "1.25",
  },
  gates: {
    hasBlockingActiveOrders: false,
    partiallyFilledRecoveryBuyCount: 1,
    cycleAccumulating: true,
  },
}

test("preserves explicit null LPR input objects as missing-state evidence", () => {
  const sanitized = sanitizeOrderDiagnosticRecord({
    message: "LPR_ORDER_TRACE buy_decision.input",
    recoveryPosition: null,
    planInput: null,
    cycleState: null,
  })

  assert.equal(sanitized.recoveryPosition, null)
  assert.equal(sanitized.planInput, null)
  assert.equal(sanitized.cycleState, null)
})

test("retains bounded decision, market and fill summaries", () => {
  assert.deepEqual(
    sanitizeOrderDiagnosticRecord(nestedDiagnosticRecord),
    expectedNestedDiagnosticRecord,
    "Safe policy inputs and decisions remain visible without arbitrary nested payloads.",
  )
})

test("preserves bounded decision explanations and original failure causes", () => {
  const sanitized = sanitizeOrderDiagnosticRecord({
    message: "LPR_ORDER_TRACE buy_decision.output",
    reason: "BUY is blocked because the recovery cycle is unresolved.",
    reasonCode: "CYCLE_UNRESOLVED",
    buyDecision: {
      outcome: "BLOCK",
      reasonCode: "CYCLE_UNRESOLVED",
      explanation: "The prior recovery cycle has no confirmed terminal SELL.",
    },
    failure: {
      name: "LegacyPositionReducerBuyPolicyEvaluationError",
      code: "HARVESTER_LPR_BUY_POLICY_EVALUATION_FAILED",
      message: "Legacy Position Reducer BUY policy evaluation failed.",
      cause: new TypeError("Cannot read properties of undefined (reading 'filter')"),
    },
    accountSnapshot: {
      apiKey: "must-not-appear",
    },
  })

  assert.equal(sanitized.reason, "BUY is blocked because the recovery cycle is unresolved.")
  assert.equal(sanitized.reasonCode, "CYCLE_UNRESOLVED")
  assert.equal(sanitized.buyDecision.explanation, "The prior recovery cycle has no confirmed terminal SELL.",
    "A bounded, allowlisted explanation must remain visible with its stable reason code.")
  assert.equal(sanitized.failure.cause.name, "TypeError",
    "Native Error names inherited from the Error prototype must remain visible.")
  assert.equal(sanitized.failure.cause.message, "Cannot read properties of undefined (reading 'filter')")
  assert.equal(typeof sanitized.failure.cause.stack, "string",
    "A safe original TypeError stack must remain available for final diagnosis.")
  delete sanitized.failure.cause.stack

  assert.deepEqual(sanitized, {
    message: "LPR_ORDER_TRACE buy_decision.output",
    reason: "BUY is blocked because the recovery cycle is unresolved.",
    reasonCode: "CYCLE_UNRESOLVED",
    buyDecision: {
      outcome: "BLOCK",
      reasonCode: "CYCLE_UNRESOLVED",
      explanation: "The prior recovery cycle has no confirmed terminal SELL.",
    },
    failure: {
      name: "LegacyPositionReducerBuyPolicyEvaluationError",
      code: "HARVESTER_LPR_BUY_POLICY_EVALUATION_FAILED",
      message: "Legacy Position Reducer BUY policy evaluation failed.",
      cause: {
        name: "TypeError",
        message: "Cannot read properties of undefined (reading 'filter')",
      },
    },
  }, "The operator must see the safe original failure and cause without raw account payloads.")
})

test("preserves safe invalid numeric inputs so LPR validation failures are diagnosable", () => {
  const sanitized = sanitizeOrderDiagnosticRecord({
    message: "LPR_ORDER_TRACE snapshot.input",
    marketPrice: {
      symbol: "ADAUSDT",
      price: "not-a-price",
    },
    recoveryPosition: {
      positionId: "position-1",
      quantity: "not-a-quantity",
      spent: "NaN",
    },
  })

  assert.equal(sanitized.marketPrice.price, "not-a-price",
    "A safe malformed market price must remain visible instead of disappearing.")
  assert.equal(sanitized.recoveryPosition.quantity, "not-a-quantity",
    "A safe malformed recovery quantity must remain visible.")
  assert.equal(sanitized.recoveryPosition.spent, "NaN",
    "Non-finite numeric input must remain visible as a diagnostic string.")
})


test("preserves normalized LPR dynamic price-bound decision evidence", () => {
  const record = {
    message: "LPR_ORDER_TRACE reservation.dynamic_price_bounds.result",
    priceIncrement: "0.001",
    dynamicPriceConstraintPresent: true,
    resolvedPrice: "2.041",
    bounds: {
      status: "SUPPORTED",
      side: "SELL",
      minPrice: "2.041",
      maxPrice: "2.050",
      observedAt: 123,
      source: "SIMULATED_REFERENCE_DATA",
    },
    explanation: "SELL price raised to the current permitted interval",
  }

  const sanitized = sanitizeOrderDiagnosticRecord(record)

  assert.equal(sanitized.priceIncrement, "0.001")
  assert.equal(sanitized.dynamicPriceConstraintPresent, true)
  assert.equal(sanitized.resolvedPrice, "2.041")
  assert.deepEqual(sanitized.bounds, record.bounds)
  assert.equal(sanitized.explanation, record.explanation)
})

test("preserves exchange rules and active orders across repeated diagnostic sanitization", () => {
  const record = {
    message: "LPR_ORDER_TRACE sell_decision.input",
    tradingRules: [{
      invalidEntry: false,
      entryType: "object",
      type: "PRICE_INCREMENT",
      status: "SUPPORTED",
      amount: "0.01",
    }],
    activeOrders: [{
      clientOrderId: "lpr-sell-1",
      side: "SELL",
      status: "OPEN",
      ownership: {
        strategyId: "legacy-position-reducer",
        cycleId: "cycle-1",
      },
    }],
  }
  const once = sanitizeOrderDiagnosticRecord(record)
  const twice = sanitizeOrderDiagnosticRecord(once)

  assert.deepEqual(twice.tradingRules, once.tradingRules)
  assert.deepEqual(twice.activeOrders, once.activeOrders)
  assert.equal(twice.tradingRules.constraintCount, 1)
  assert.equal(twice.activeOrderCount, 1)
})


test("retains human-readable reasons for both BUY and SELL decisions without exposing unsafe text", () => {
  const sanitized = sanitizeOrderDiagnosticRecord({
    message: "LPR_ORDER_TRACE sell_decision.output",
    reason: "SELL is waiting because reconciliation is incomplete.",
    reasonCode: "RECONCILIATION_INCOMPLETE",
    sellDecision: {
      outcome: "WAIT",
      reasonCode: "RECONCILIATION_INCOMPLETE",
      explanation: "The order snapshot is not authoritative yet.",
    },
    buyDecision: {
      outcome: "BLOCK",
      reasonCode: "STRATEGY_STOPPED",
      explanation: "The durable STOP gate still blocks new BUY spending.",
    },
    authorizationSummary: {
      allowed: false,
      reasonCode: "AUTHORIZATION_DENIED",
      reason: "Authorization denied because an account-wide safety blocker is active.",
    },
    failedGates: ["RECONCILIATION_COMPLETE", "SELL_ADMISSION_OPEN"],
    unsafeReason: "must-not-appear",
  })

  assert.equal(sanitized.reason, "SELL is waiting because reconciliation is incomplete.")
  assert.equal(sanitized.sellDecision.explanation, "The order snapshot is not authoritative yet.")
  assert.equal(sanitized.buyDecision.explanation, "The durable STOP gate still blocks new BUY spending.")
  assert.equal(sanitized.authorizationSummary.reason,
    "Authorization denied because an account-wide safety blocker is active.")
  assert.deepEqual(sanitized.failedGates, ["RECONCILIATION_COMPLETE", "SELL_ADMISSION_OPEN"])
  assert.equal(JSON.stringify(sanitized).includes("must-not-appear"), false)
})


test("preserves fee-inclusive BUY commitment facts in allowlisted diagnostics", () => {
  const sanitized = sanitizeOrderDiagnosticRecord({
    message: "LPR_ORDER_TRACE buy_decision.result",
    buyDisposition: {
      status: "BLOCKED",
      reason: "REASON: fee-inclusive BUY commitment exceeds the remaining investment budget",
      quoteFeeRate: "0.002",
      buyQuoteCommitment: "10.01499",
      investmentLimit: "10.01",
      privateSetting: "must-not-appear",
    },
    action: {
      side: "BUY",
      price: "1.999",
      quantity: "5",
      notional: "9.995",
      quoteFeeRate: "0.002",
      quoteCommitment: "10.01499",
      apiKey: "must-not-appear",
    },
  })

  assert.deepEqual(sanitized.buyDisposition, {
    status: "BLOCKED",
    reason: "REASON: fee-inclusive BUY commitment exceeds the remaining investment budget",
    quoteFeeRate: "0.002",
    buyQuoteCommitment: "10.01499",
    investmentLimit: "10.01",
  }, "The decision diagnostic must retain the exact fee-inclusive budget facts and reject private fields.")
  assert.deepEqual(sanitized.action, {
    side: "BUY",
    price: "1.999",
    quantity: "5",
    notional: "9.995",
    quoteFeeRate: "0.002",
    quoteCommitment: "10.01499",
  }, "The order diagnostic must retain the exact quote fee reserve used for authorization.")
})
