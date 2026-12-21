import assert from "node:assert/strict"
import test from "node:test"
import {
  createActiveOrderDiagnostics,
  createRawTransitionSnapshotDiagnostic,
  createTransitionSnapshotDiagnostic,
} from "./transition-snapshot-diagnostic-data.js"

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
  assert.equal(order.ownership, undefined,
    "Ownership fields must be emitted as explicit diagnostic fields, not nested payloads.")
  assert.equal(order.cycleId, "cycle-1",
    "The active-order trace must preserve the exact recovery cycle identity.")
  assert.equal(order.executedQuantity, "2",
    "The active-order trace must preserve the exact executed quantity.")
})

test("marks missing active-order evidence instead of treating it as an empty collection", () => {
  assert.equal(createActiveOrderDiagnostics({
    activeOrders: undefined,
  }), undefined,
    "Missing order evidence must remain distinguishable from a valid empty order set.")
})

test("captures raw snapshot input before validation with every readiness gate", () => {
  const diagnostic = createRawTransitionSnapshotDiagnostic({
    input: {
      symbol: "ZROUSDT",
      marketPrice: {
        symbol: "ZROUSDT",
        price: "12.3",
      },
      pairConfig: {
        orderQuantity: "5",
        externalOrdersPolicy: "IGNORE",
      },
      marketMetadata: {
        market: {
          id: "binance:ZROUSDT",
          symbol: "ZROUSDT",
        },
        tradingRules: {
          constraints: [],
        },
      },
    },
    snapshot: {
      activeOrders: [],
      strategyStopped: false,
      buyAdmissionBlocked: false,
      sellAdmissionBlocked: false,
      marketPaused: false,
      reconciliationComplete: false,
      openOrdersReconciled: false,
      blockingOpenOrdersPresent: true,
      marketPriceFresh: false,
      requiresReconciliation: true,
      safetyHaltRequired: false,
      accountingFailed: false,
      reconciliationBlockers: ["BLOCKING_OPEN_ORDERS", "MARKET_PRICE_STALE", "RECONCILIATION_REQUIRED"],
      readinessBlockers: ["BLOCKING_OPEN_ORDERS", "MARKET_PRICE_STALE", "RECONCILIATION_REQUIRED"],
    },
  })

  assert.equal(diagnostic.marketPrice.price, "12.3",
    "The raw snapshot trace must preserve the exact incoming market price.")
  assert.equal(diagnostic.readiness.reconciliationComplete, false,
    "The raw snapshot trace must preserve the blocked reconciliation gate.")
  assert.deepEqual(diagnostic.readiness.reconciliationBlockers, [
    "BLOCKING_OPEN_ORDERS",
    "MARKET_PRICE_STALE",
    "RECONCILIATION_REQUIRED",
  ], "The raw snapshot trace must identify every independent reconciliation blocker.")
  assert.equal(diagnostic.readiness.sellAdmissionBlocked, false,
    "The raw snapshot trace must preserve the SELL admission gate.")
  assert.equal(diagnostic.activeOrdersValid, true,
    "The raw snapshot trace must distinguish a valid empty order set.")
})

test("keeps malformed recovery inventory visible without changing fail-closed behavior", () => {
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
