import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createLprReadinessSnapshot,
  createRuntimeAdmissionState,
  ensureLprReasonPrefix,
  isMarketPaused,
  traceLprOrder,
} from "./runtime-readiness.js"

test("normalizes LPR reason prefixes without changing empty or non-string values", () => {
  assert.equal(ensureLprReasonPrefix("blocked"), "REASON: blocked")
  assert.equal(ensureLprReasonPrefix("REASON: blocked"), "REASON: blocked")
  assert.equal(ensureLprReasonPrefix("  "), "  ")
  assert.equal(ensureLprReasonPrefix(null), null)
})

test("detects operator, durable and transient market pauses", () => {
  const symbol = "ADAUSDT"
  assert.equal(isMarketPaused({
    state: { paused: new Set([symbol]) },
    symbol,
  }), true)
  assert.equal(isMarketPaused({
    state: { durablePausedMarkets: new Set([symbol]) },
    symbol,
  }), true)
  assert.equal(isMarketPaused({
    state: { operatorPausedMarkets: new Set([symbol]) },
    symbol,
  }), true)
  assert.equal(isMarketPaused({
    state: {},
    symbol,
  }), false)
})

test("derives readiness blockers from unknown or unsafe reconciliation evidence", () => {
  const snapshot = createLprReadinessSnapshot({
    state: {
      requiresReconciliation: true,
      safetyHaltRequired: false,
      accountingFailed: false,
    },
    symbol: "ADAUSDT",
    marketPrice: { price: "1" },
    strategyStopped: false,
    buyAdmissionBlocked: true,
    sellAdmissionBlocked: false,
    marketPaused: false,
    stopState: {
      status: "STOPPED",
      decision: { explanation: "operator stop" },
    },
    isMarketPriceFresh: () => false,
    hasBlockingOpenOrdersForSymbol: () => undefined,
  })
  assert.deepEqual(snapshot.reconciliationBlockers, [
    "OPEN_ORDERS_RECONCILIATION_UNKNOWN",
    "MARKET_PRICE_STALE",
    "RECONCILIATION_REQUIRED",
  ])
  assert.equal(snapshot.reconciliationComplete, false)
  assert.equal(snapshot.openOrdersReconciled, false)
  assert.equal(snapshot.buyAdmissionBlockedReason, "operator stop")
  assert.deepEqual(snapshot.readinessBlockers, [
    "BUY_ADMISSION_BLOCKED",
    "OPEN_ORDERS_RECONCILIATION_UNKNOWN",
    "MARKET_PRICE_STALE",
    "RECONCILIATION_REQUIRED",
  ])
})

test("creates admission state from the durable STOP workflow and runtime status", () => {
  const state = createRuntimeAdmissionState({
    stopState: { status: "STOPPED" },
    legacyPositionReducerStopWorkflow: {
      isBuyAdmissionBlocked: () => false,
      isSellAdmissionBlocked: () => true,
      getBuyAdmissionBlockReason: () => "buy reason",
      getSellAdmissionBlockReason: () => "sell reason",
    },
    isStopping: () => false,
  })
  assert.deepEqual(state, {
    strategyStopped: false,
    buyAdmissionBlocked: true,
    sellAdmissionBlocked: true,
    buyAdmissionBlockedReason: "buy reason",
    sellAdmissionBlockedReason: "sell reason",
  })
})

test("emits strategy-owned diagnostics with normalized reason", () => {
  let record
  traceLprOrder({
    logger: {
      debug: (value) => {
        record = value
      },
    },
    event: {
      message: "test",
      reason: "blocked",
    },
  })
  assert.equal(record.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(record.reason, "REASON: blocked")
  assert.equal(record.explanation, "REASON: blocked")
})
