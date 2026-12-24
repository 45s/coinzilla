import assert from "node:assert/strict"
import test from "node:test"
import {
  createAuthorizationDiagnostic,
  createBuyPolicyInputDiagnostic,
  createDiagnosticErrorCodes,
  createOrderActionDiagnostic,
  createOrderIntentDiagnostic,
  createPolicyDecisionDiagnostic,
  createPolicyFailureDiagnostic,
  createSellPolicyInputDiagnostic,
  createSubmissionDiagnostic,
  createSubmissionTraceDiagnostic,
  createSubmittedOrderDiagnostic,
  getAuthorizationFailure,
  getAuthorizationReasonCode,
  getBuyDecisionBranch,
  getBuyDecisionOutcomeBranch,
  getBuyDecisionReasonBranch,
  getSellDecisionBranch,
} from "./transition-policy-diagnostic-data.js"

const snapshot = {
  cycleState: {
    cycleId: "cycle-1",
    positionId: "position-1",
    status: "ACCUMULATING",
  },
  recoveryPosition: {
    positionId: "position-1",
    quantity: "2",
    spent: "20",
  },
  planInput: {
    recoveryQuantity: "2",
    recoveryCostBasis: "20",
  },
  activeOrders: [],
  strategyStopped: false,
  buyAdmissionBlocked: false,
  sellAdmissionBlocked: false,
  marketPaused: false,
  reconciliationComplete: true,
}

const input = {
  symbol: "ZROUSDT",
  marketPrice: {
    symbol: "ZROUSDT",
    price: "12.3",
  },
  pairConfig: {
    orderQuantity: "5",
    minProfit: "1",
    externalOrdersPolicy: "IGNORE",
    legacyPosition: {
      quantity: "10",
      invested: "100",
    },
  },
  marketMetadata: {
    market: {
      id: "binance:ZROUSDT",
      symbol: "ZROUSDT",
    },
    orderType: "LIMIT_MAKER",
    supportedOrderTypes: ["LIMIT_MAKER"],
    tradingRules: {
      constraints: [{
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: {
          amount: "0.1",
        },
      }],
    },
  },
}

test("captures complete BUY and SELL policy inputs", () => {
  const buyInput = createBuyPolicyInputDiagnostic({
    snapshot,
    input,
  })
  const sellInput = createSellPolicyInputDiagnostic({
    snapshot,
    input,
  })

  assert.equal(buyInput.marketPrice.price, "12.3",
    "The BUY trace must preserve the exact market price used by policy.")
  assert.equal(buyInput.pairConfig.orderQuantity, "5",
    "The BUY trace must preserve the configured tranche quantity.")
  assert.equal(buyInput.readiness.reconciliationComplete, true,
    "The BUY trace must expose the reconciliation gate.")
  assert.equal(sellInput.planInput.recoveryQuantity, "2",
    "The SELL trace must preserve the recovery planner quantity.")
  assert.equal(sellInput.marketMetadata.marketId, "binance:ZROUSDT",
    "The SELL trace must preserve canonical market identity.")
})

test("classifies an internal BUY policy failure separately from an ordinary STOP", () => {
  assert.equal(getBuyDecisionBranch({
    buyDecision: {
      failure: {
        name: "LegacyPositionReducerBuyPolicyEvaluationError",
      },
      decision: {
        outcome: "BLOCK",
      },
    },
  }), "POLICY_FAILURE",
  "An internal policy exception must be distinguishable from an ordinary fail-closed STOP.")
})

test("retains broker rejection reason, order identity and module-specific error code", () => {
  const diagnostic = createSubmissionTraceDiagnostic({
    submission: {
      ok: false,
      errors: [{
        name: "LegacyPositionReducerOrderSubmissionError",
        code: "HARVESTER_LPR_ORDER_SUBMISSION_FAILED",
        message: "Broker rejected the order",
      }],
      data: {
        reasonCode: "BROKER_REJECTED",
        order: {
          clientOrderId: "lpr-buy-1",
          brokerOrderId: "exchange-1",
          side: "BUY",
          status: "REJECTED",
          market: {
            symbol: "ZROUSDT",
            id: "binance:ZROUSDT",
          },
        },
      },
    },
  })

  assert.equal(diagnostic.reasonCode, "BROKER_REJECTED",
    "The submission trace must preserve the stable broker outcome code.")
  assert.equal(diagnostic.reason, "Broker rejected the order",
    "The submission trace must preserve the human-readable broker outcome reason.")
  assert.equal(diagnostic.order.brokerOrderId, "exchange-1",
    "The submission trace must preserve the canonical broker order identity.")
  assert.equal(diagnostic.failure.code, "HARVESTER_LPR_ORDER_SUBMISSION_FAILED",
    "The submission trace must preserve the stable module-specific error code.")
})

test("returns a typed failed authorization result for malformed authorizer output", () => {
  const result = getAuthorizationFailure({
    authorization: undefined,
  })

  assert.equal(result.ok, false,
    "Malformed authorization output must become a failed result.")
  assert.equal(result.errors[0].message,
    "Legacy Position Reducer action authorization returned an invalid result",
    "The authorization diagnostic must retain its exact module-specific failure.")
})


test("captures action, intent, decision and nested policy failure diagnostics", () => {
  const action = createOrderActionDiagnostic({
    action: {
      strategyId: "legacy-position-reducer",
      side: "BUY",
      purpose: "RECOVERY_BUY",
      quantity: "5",
      price: "12.2",
      plan: { price: "12.1" },
      positionId: "position-1",
      cycleId: "cycle-1",
    },
  })
  const intent = createOrderIntentDiagnostic({
    orderIntent: {
      side: "SELL",
      type: "LIMIT_MAKER",
      quantity: "2",
      plan: { price: "13" },
    },
  })
  const decision = createPolicyDecisionDiagnostic({
    decision: {
      decision: {
        outcome: "SUBMIT",
        reasonCode: "ELIGIBLE",
      },
      orderIntent: {
        side: "BUY",
        quantity: "5",
      },
      action: {
        side: "BUY",
        quantity: "5",
      },
    },
  })
  const failure = createPolicyFailureDiagnostic({
    failure: new Error("Policy failed", {
      cause: new TypeError("Invalid policy input"),
    }),
  })

  assert.equal(createOrderActionDiagnostic({}), null)
  assert.equal(createOrderIntentDiagnostic({}), null)
  assert.equal(action.cycleId, "cycle-1")
  assert.equal(intent.plannedPrice, "13")
  assert.equal(decision.orderIntent.side, "BUY")
  assert.equal(decision.action.side, "BUY")
  assert.equal(failure.cause.name, "TypeError")
  assert.equal(createPolicyFailureDiagnostic({}), undefined)
})

test("classifies every LPR BUY and SELL policy outcome branch", () => {
  const sellCases = [
    ["SUBMIT", "ELIGIBLE_SELL"],
    ["RECONCILE", "ORDER_RECONCILIATION"],
    ["WAIT", "SELL_WAIT"],
    ["BLOCK", "FAIL_CLOSED_STOP"],
    ["NO_ACTION", "SELL_NO_ACTION"],
  ]
  for (const [outcome, expected] of sellCases) {
    assert.equal(getSellDecisionBranch({
      sellDecision: { decision: { outcome } },
    }), expected)
  }
  const buyOutcomeCases = [
    ["SUBMIT", "ELIGIBLE_BUY"],
    ["RECONCILE", "ORDER_RECONCILIATION"],
    ["BLOCK", "FAIL_CLOSED_STOP"],
    ["WAIT", "POLICY_WAIT"],
    ["NO_ACTION", "POLICY_NO_ACTION"],
  ]
  for (const [outcome, expected] of buyOutcomeCases) {
    assert.equal(getBuyDecisionOutcomeBranch({ outcome }), expected)
  }
  const reasonCases = [
    ["RECONCILIATION_INCOMPLETE", "RECONCILIATION_GATE"],
    ["STRATEGY_STOPPED", "READINESS_GATE"],
    ["MARKET_PAUSED", "READINESS_GATE"],
    ["BUY_EXCHANGE_FILTER_REJECTED", "EXCHANGE_FILTER"],
    ["INVESTMENT_LIMIT_REACHED", "INVESTMENT_LIMIT"],
    ["WAIT_FOR_EXISTING_RS_BUY", "EXISTING_ORDER_LIFECYCLE"],
    ["WAIT_FOR_EXISTING_RS_SELL", "EXISTING_ORDER_LIFECYCLE"],
    ["CYCLE_CLOSED", "CYCLE_LIFECYCLE_BLOCK"],
    ["CYCLE_UNRESOLVED", "CYCLE_LIFECYCLE_BLOCK"],
    ["UNMODELED", undefined],
  ]
  for (const [reasonCode, expected] of reasonCases) {
    assert.equal(getBuyDecisionReasonBranch({ reasonCode }), expected)
  }
})

test("captures authorization and submission results without raw broker payloads", () => {
  const authorization = createAuthorizationDiagnostic({
    authorization: {
      ok: true,
      data: {
        allowed: true,
        reasonCode: "AUTHORIZED",
      },
      errors: [],
    },
  })
  const submission = createSubmissionDiagnostic({
    submission: {
      ok: true,
      data: {
        submitted: true,
        submittedOrders: [{ brokerOrderId: "exchange-1" }],
        order: {
          clientOrderId: "lpr-buy-1",
          brokerOrderId: "exchange-1",
          market: {
            symbol: "ZROUSDT",
            id: "binance:ZROUSDT",
          },
          side: "BUY",
          status: "NEW",
        },
      },
    },
  })
  const order = createSubmittedOrderDiagnostic({
    order: {
      clientOrderId: "lpr-sell-1",
      market: {
        symbol: "ZROUSDT",
        id: "binance:ZROUSDT",
      },
      side: "SELL",
      ownership: {
        strategyId: "legacy-position-reducer",
        cycleId: "cycle-1",
      },
    },
  })

  assert.equal(authorization.allowed, true)
  assert.deepEqual(createDiagnosticErrorCodes({
    errors: [{ code: "E1" }, { name: "NamedError" }, {}],
  }), ["E1", "NamedError", "UNKNOWN"])
  assert.deepEqual(createDiagnosticErrorCodes({}), [])
  assert.equal(submission.submittedOrderCount, 1)
  assert.equal(submission.order.brokerOrderId, "exchange-1")
  assert.equal(order.cycleId, "cycle-1")
  assert.equal(createSubmittedOrderDiagnostic({}), null)
  assert.equal(createSubmissionDiagnostic({}).submittedOrderCount, 0)
})

test("resolves authorization success, denial and exact failure reason precedence", () => {
  const denied = {
    ok: false,
    errors: [{ code: "DENIED" }],
  }

  assert.equal(getAuthorizationFailure({
    authorization: {
      ok: true,
      data: { allowed: true },
    },
  }), null)
  assert.equal(getAuthorizationFailure({ authorization: denied }), denied)
  assert.equal(getAuthorizationReasonCode({
    authorization: {
      data: {
        reason: "FIRST",
        reasonCode: "SECOND",
      },
    },
  }), "SECOND")
  assert.equal(getAuthorizationReasonCode({
    authorization: { errors: [{ code: "FALLBACK" }] },
  }), "FALLBACK")
  assert.equal(getAuthorizationReasonCode({}), null)
})
