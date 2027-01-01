import assert from "node:assert/strict"
import test from "node:test"
import {
  createLegacyPositionReducerRuntimeSnapshotDiagnostic,
  getLegacyPositionReducerRuntimeSnapshot,
  traceRuntimeSnapshot,
} from "./runtime-diagnostics.js"

test("collects canonical runtime snapshot and portfolio identity diagnostics", async () => {
  const portfolio = { positions: [{ symbol: "ADAUSDT" }] }
  let transitionInput
  const result = await getLegacyPositionReducerRuntimeSnapshot({
    input: {
      symbol: "ADAUSDT",
      state: {
        paused: new Set(),
        durablePausedMarkets: new Set(),
        operatorPausedMarkets: new Set(),
      },
      marketPrice: { price: "1" },
      marketMetadata: { market: { id: "market-1" } },
      pairConfig: { minProfit: "0.1" },
    },
    legacyPositionReducerWorkflow: {
      getPortfolio: () => portfolio,
      getTransitionSnapshot: (input) => {
        transitionInput = input
        return {
          marketId: "market-1",
          cycleState: { status: "ACCUMULATING" },
          activeOrders: [],
          stopState: input.stopState,
          ...input,
        }
      },
    },
    legacyPositionReducerStopWorkflow: {
      getState: async () => ({ status: "RUNNING" }),
      isBuyAdmissionBlocked: () => false,
      isSellAdmissionBlocked: () => false,
    },
    getAccountSnapshot: async ({ symbol }) => ({ symbol }),
    getPortfolio: () => portfolio,
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
  })
  assert.equal(transitionInput.accountSnapshot.symbol, "ADAUSDT")
  assert.equal(result.marketId, "market-1")
  assert.equal(result.portfolioStateShared, true)
  assert.equal(result.portfolioPositionCount, 1)
})

test("builds a frozen diagnostic with explicit admission and malformed-order evidence", () => {
  const diagnostic = createLegacyPositionReducerRuntimeSnapshotDiagnostic({
    input: {
      symbol: "ADAUSDT",
      marketEventId: "event-1",
      marketPrice: { price: "1.25" },
    },
    snapshot: {
      marketId: "market-1",
      portfolioReaderAvailable: true,
      canonicalPortfolioReaderAvailable: true,
      portfolioStateShared: true,
      cycleState: { status: "ACCUMULATING" },
      activeOrders: [null, {
        clientOrderId: "order-1",
        side: "BUY",
        status: "OPEN",
        executedQuantity: { amount: "2" },
      }],
      stopState: {
        status: "STOPPED",
        decision: { explanation: "operator stop" },
      },
      buyAdmissionBlocked: true,
      sellAdmissionBlocked: false,
      buyAdmissionBlockedReason: "operator stop",
      sellAdmissionBlockedReason: null,
      marketPaused: false,
      reconciliationComplete: false,
      openOrdersReconciled: false,
      blockingOpenOrdersPresent: true,
      marketPriceFresh: false,
      requiresReconciliation: true,
      safetyHaltRequired: false,
      accountingFailed: false,
      reconciliationBlockers: ["BLOCKING_OPEN_ORDERS"],
      readinessBlockers: ["BUY_ADMISSION_BLOCKED"],
    },
  })
  assert.equal(Object.isFrozen(diagnostic), true)
  assert.equal(diagnostic.reasonCode, "BUY_ADMISSION_BLOCKED")
  assert.equal(diagnostic.reason, "REASON: operator stop")
  assert.equal(diagnostic.activeOrderCount, 2)
  assert.deepEqual(diagnostic.activeOrders[0], {
    invalidEntry: true,
    entryType: "null",
  })
  assert.deepEqual(diagnostic.activeOrders[1], {
    clientOrderId: "order-1",
    side: "BUY",
    status: "OPEN",
    executedQuantity: "2",
  })
  assert.equal(diagnostic.readiness.marketPriceFresh, false)
})

test("traces runtime snapshots with the canonical trace event name", () => {
  let emitted
  traceRuntimeSnapshot({
    logger: {
      debug: (event) => {
        emitted = event
      },
    },
    diagnostic: {
      symbol: "ADAUSDT",
      reason: "REASON: blocked",
    },
  })
  assert.equal(emitted.message, "LPR_ORDER_TRACE runtime.snapshot")
  assert.equal(emitted.symbol, "ADAUSDT")
})
