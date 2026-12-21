import assert from "node:assert/strict"
import test from "node:test"
import {
  createActiveOrderDiagnostics,
  createBuyPolicyInputDiagnostic,
  createSellPolicyInputDiagnostic,
  createSubmissionTraceDiagnostic,
  createTransitionSnapshotDiagnostic,
  getBuyDecisionBranch,
} from "./transition-diagnostic-data.js"

test("captures canonical LPR active-order identity and ownership", () => {
  const [order] = createActiveOrderDiagnostics({
    activeOrders: [{
      clientOrderId: "lpr-buy-1",
      brokerOrderId: "exchange-1",
      market: {
        id: "binance:ZROUSDT",
        symbol: "ZROUSDT",
      },
      side: "BUY",
      status: "PARTIALLY_FILLED",
      ownership: {
        strategyId: "legacy-position-reducer",
        positionId: "position-1",
        cycleId: "cycle-1",
        purpose: "RECOVERY_BUY",
      },
      originalQuantity: {
        amount: "5",
      },
      executedQuantity: {
        amount: "2",
      },
    }],
  })

  assert.equal(order.clientOrderId, "lpr-buy-1",
    "The active-order trace must preserve the canonical client correlation ID.")
  assert.equal(order.brokerOrderId, "exchange-1",
    "The active-order trace must preserve the exchange's canonical order ID.")
  assert.equal(order.ownership.cycleId, undefined,
    "Ownership fields must be emitted as explicit diagnostic fields, not nested payloads.")
  assert.equal(order.cycleId, "cycle-1",
    "The active-order trace must preserve the exact recovery cycle identity.")
  assert.equal(order.executedQuantity, "2",
    "The active-order trace must preserve the exact executed quantity.")
})

test("marks a missing active-order collection as invalid instead of treating it as empty", () => {
  assert.equal(createActiveOrderDiagnostics({
    activeOrders: undefined,
  }), undefined,
    "Missing order evidence must remain distinguishable from a valid empty order set.")
})

test("captures complete BUY and SELL policy input diagnostics", () => {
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

test("classifies a failed BUY policy separately from ordinary STOP outcomes", () => {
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

test("retains submission cause and order evidence in bounded diagnostics", () => {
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

test("keeps malformed recovery inventory fail-closed while exposing the validation failure", () => {
  const gates = createTransitionSnapshotDiagnostic({
    snapshot: {
      activeOrders: [],
      recoveryPosition: {
        quantity: "invalid",
      },
    },
  })

  assert.equal(gates.recoveryInventoryValidationFailed, true,
    "Malformed recovery quantity must be visible as a failed inventory diagnostic.")
  assert.equal(gates.activeOrdersValid, true,
    "A valid empty active-order collection must remain distinct from missing evidence.")
})
