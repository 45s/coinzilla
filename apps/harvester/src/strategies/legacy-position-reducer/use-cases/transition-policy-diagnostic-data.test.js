import assert from "node:assert/strict"
import test from "node:test"
import {
  createBuyPolicyInputDiagnostic,
  createSellPolicyInputDiagnostic,
  createSubmissionTraceDiagnostic,
  getAuthorizationFailure,
  getBuyDecisionBranch,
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

  assert.equal(diagnostic.reason, "BROKER_REJECTED",
    "The submission trace must preserve the exact broker outcome reason.")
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
