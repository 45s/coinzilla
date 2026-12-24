import assert from "node:assert/strict"
import test from "node:test"
import {
  createActiveOrderDiagnostics,
  createCanonicalMarketInputDiagnostic,
  createCycleStateDiagnostic,
  createLegacyPositionInputDiagnostic,
  createMarketMetadataInputDiagnostic,
  createMarketPriceInputDiagnostic,
  createPairConfigInputDiagnostic,
  createPlanInputDiagnostic,
  createRawTransitionSnapshotDiagnostic,
  createRecoveryPositionDiagnostic,
  createSnapshotAccountingDiagnostic,
  createSnapshotLifecycleDiagnostic,
  createSnapshotOrderDiagnostic,
  createSnapshotReadinessDiagnostic,
  createSnapshotStopDiagnostic,
  createTradingRuleCollectionDiagnostic,
  createTradingRuleDiagnostics,
  createTransitionInputDiagnostic,
  createTransitionSnapshotDiagnostic,
  createValidatedTransitionSnapshotDiagnostic,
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

test("marks missing and malformed active-order evidence instead of treating it as empty", () => {
  assert.equal(createActiveOrderDiagnostics({
    activeOrders: undefined,
  }), undefined,
    "Missing order evidence must remain distinguishable from a valid empty order set.")
  const [invalidOrder] = createActiveOrderDiagnostics({
    activeOrders: [null],
  })
  assert.equal(invalidOrder.invalidEntry, true,
    "Malformed order entries must be visible instead of throwing during diagnostics.")
  const gates = createTransitionSnapshotDiagnostic({
    snapshot: {
      activeOrders: undefined,
    },
  })
  assert.equal(gates.activeOrdersValid, false,
    "A missing raw active-order collection must be identified as invalid.")
  assert.equal(gates.hasBlockingActiveOrders, true,
    "Missing active-order evidence must remain fail-closed.")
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


test("captures market metadata, exchange rules and configured pair inputs", () => {
  const marketMetadata = {
    market: {
      id: "binance:ZROUSDT",
      symbol: "ZROUSDT",
      baseAsset: { id: "ZRO" },
      quoteAsset: { id: "USDT" },
    },
    orderType: "LIMIT_MAKER",
    supportedOrderTypes: ["LIMIT_MAKER"],
    tradingRules: {
      constraints: [{
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: { amount: "0.1" },
      }, null],
    },
  }
  const market = createCanonicalMarketInputDiagnostic({ marketMetadata })
  const rules = createTradingRuleDiagnostics({ marketMetadata })
  const collection = createTradingRuleCollectionDiagnostic({ marketMetadata })
  const metadata = createMarketMetadataInputDiagnostic({ marketMetadata })
  const price = createMarketPriceInputDiagnostic({
    marketPrice: {
      symbol: "ZROUSDT",
      price: "12.3",
      timestamp: 10,
    },
  })
  const pair = createPairConfigInputDiagnostic({
    pairConfig: {
      orderQuantity: "5",
      externalOrdersPolicy: "IGNORE",
    },
  })

  assert.equal(market.marketId, "binance:ZROUSDT")
  assert.equal(market.baseAssetId, "ZRO")
  assert.equal(rules[1].invalidEntry, true)
  assert.equal(collection.tradingRulesValid, true)
  assert.equal(metadata.supportedOrderTypes[0], "LIMIT_MAKER")
  assert.equal(metadata.supportedOrderTypesValid, true)
  assert.equal(metadata.supportedOrderTypeCount, 1)
  assert.equal(pair.externalOrdersPolicy, "IGNORE")
  assert.equal(pair.externalOrdersPolicyConfigured, true)
  assert.equal(price.price, "12.3")
  assert.equal(pair.orderQuantity, "5")
  assert.equal(createTradingRuleDiagnostics({ marketMetadata: {} }), undefined)
})

test("captures cycle, Position, plan, accounting, STOP and readiness snapshots", () => {
  const snapshot = {
    cycleState: {
      cycleId: "cycle-1",
      positionId: "position-1",
      status: "ACCUMULATING",
    },
    previousDecision: {
      outcome: "WAIT",
      reasonCode: "WAIT_FOR_MARKET",
    },
    recoveryPosition: {
      positionId: "position-1",
      quantity: "2",
      spent: "20",
    },
    planInput: {
      recoveryQuantity: "2",
      targetPrice: "11",
    },
    activeOrders: [],
    stopState: {
      status: "RUNNING",
      decision: { reasonCode: "NO_STOP" },
    },
    strategyStopped: false,
    buyAdmissionBlocked: false,
    sellAdmissionBlocked: false,
    marketPaused: false,
    reconciliationComplete: true,
    openOrdersReconciled: true,
    marketPriceFresh: true,
    reconciliationBlockers: [],
    readinessBlockers: [],
  }
  const accounting = createSnapshotAccountingDiagnostic({ snapshot })
  const lifecycle = createSnapshotLifecycleDiagnostic({ snapshot })
  const orders = createSnapshotOrderDiagnostic({ snapshot })
  const readiness = createSnapshotReadinessDiagnostic({ snapshot })
  const stop = createSnapshotStopDiagnostic({ snapshot })

  assert.equal(createCycleStateDiagnostic({ cycleState: snapshot.cycleState }).cycleId, "cycle-1")
  assert.equal(createRecoveryPositionDiagnostic({ recoveryPosition: snapshot.recoveryPosition }).quantity, "2")
  assert.equal(createPlanInputDiagnostic({ planInput: snapshot.planInput }).targetPrice, "11")
  assert.equal(accounting.pendingBuyCommitment, null)
  assert.equal(lifecycle.previousDecision.reasonCode, "WAIT_FOR_MARKET")
  assert.equal(orders.activeOrderCount, 0)
  assert.equal(readiness.openOrdersReconciled, true)
  assert.equal(stop.status, "RUNNING")
  assert.equal(createCycleStateDiagnostic({}), null)
  assert.equal(createRecoveryPositionDiagnostic({}), null)
  assert.equal(createPlanInputDiagnostic({}), null)
})

test("captures eligible and blocked active-order gate states", () => {
  const eligible = createTransitionSnapshotDiagnostic({
    snapshot: {
      activeOrders: [{
        side: "BUY",
        status: "PARTIALLY_FILLED",
        ownership: {
          strategyId: "legacy-position-reducer",
        },
      }],
      recoveryPosition: { quantity: "2" },
      cycleState: { status: "ACCUMULATING" },
      strategyStopped: false,
      buyAdmissionBlocked: false,
      sellAdmissionBlocked: false,
      marketPaused: false,
      reconciliationComplete: true,
    },
  })
  const blocked = createTransitionSnapshotDiagnostic({
    snapshot: {
      activeOrders: [{
        side: "SELL",
        status: "OPEN",
        ownership: { strategyId: "external" },
      }],
      recoveryPosition: { quantity: "0" },
      cycleState: { status: "CLOSED" },
      strategyStopped: true,
      buyAdmissionBlocked: true,
      sellAdmissionBlocked: true,
      marketPaused: true,
      reconciliationComplete: false,
    },
  })

  assert.equal(eligible.partiallyFilledRecoveryBuyCount, 1)
  assert.equal(eligible.hasBlockingActiveOrders, false)
  assert.equal(eligible.recoveryInventoryPresent, true)
  assert.equal(blocked.hasBlockingActiveOrders, true)
  assert.equal(blocked.cycleAccumulating, false)
  assert.equal(blocked.strategyRunning, false)
  assert.equal(blocked.buyAdmissionBlocked, true)
  assert.equal(blocked.sellAdmissionBlocked, true)
  assert.equal(blocked.marketUnpaused, false)
  assert.equal(blocked.recoveryInventoryPresent, false)
})

test("captures validated snapshots and transition input context", () => {
  const snapshot = {
    cycleState: {
      cycleId: "cycle-1",
      positionId: "position-1",
      status: "ACCUMULATING",
    },
    recoveryPosition: undefined,
    planInput: { recoveryQuantity: "0" },
    pendingBuyCommitment: "0",
    activeOrders: [],
    stopState: { status: "RUNNING" },
    strategyStopped: false,
    buyAdmissionBlocked: false,
    sellAdmissionBlocked: false,
    marketPaused: false,
    reconciliationComplete: true,
    openOrdersReconciled: true,
    marketPriceFresh: true,
    reconciliationBlockers: [],
    readinessBlockers: [],
  }
  const validated = createValidatedTransitionSnapshotDiagnostic({
    snapshot,
    sellEligibility: {
      eligible: false,
      reasonCode: "NO_RECOVERY_POSITION",
    },
  })
  const input = createTransitionInputDiagnostic({
    input: {
      marketPrice: {
        symbol: "ZROUSDT",
        price: "12.3",
      },
      pairConfig: {
        orderQuantity: "5",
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
        tradingRules: { constraints: [] },
      },
    },
  })

  assert.equal(validated.sellEligibility, false)
  assert.equal(validated.sellEligibilityReasonCode, "NO_RECOVERY_POSITION")
  assert.equal(validated.activeOrderCount, 0)
  assert.equal(input.marketPrice.price, "12.3")
  assert.equal(input.legacyPosition.invested, "100")
  assert.equal(createLegacyPositionInputDiagnostic({
    pairConfig: { legacyPosition: { quantity: "1" } },
  }).quantity, "1")
})
