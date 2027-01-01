import assert from "node:assert/strict"
import test from "node:test"

import { getBuyEvidenceSignatureFromState } from "./shutdown-safety-order-evidence.js"
import { createMarketSafetyDiagnostics } from "./shutdown-safety-diagnostics.js"

function createState() {
  return {
    shutdownBuyGate: true,
    registry: {
      orders: [],
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
    prices: new Map([[
      "BTCUSDT",
      {
        price: "100",
        timestamp: 123,
      },
    ]]),
    marketPriceEventIds: new Map([
      ["BTCUSDT", "current-event"],
    ]),
    strategySafetyPauseStatuses: new Map([["BTCUSDT", {
      reason: "ORDER_SUBMISSION_UNKNOWN",
      status: "INCOMPLETE",
      unresolvedOrders: [{
        clientOrderId: "pending-1",
        status: "UNKNOWN",
      }],
      pauseFactPersisted: true,
      blockerPersisted: false,
      incompleteReasons: ["order outcome is unknown"],
    }]]),
    paused: new Set(["BTCUSDT"]),
    durablePausedMarkets: new Set(["BTCUSDT"]),
    operatorPausedMarkets: new Set(["BTCUSDT"]),
    recoveryManagedPausedMarkets: new Set(),
    replacementIntents: new Map([
      ["BTCUSDT", true],
    ]),
    trailingBuyRepriceIntents: new Map(),
    shutdownRecoveryReplanSymbols: new Set(),
    completedRecoverySellSymbols: new Set(),
    deferredEvaluations: new Map(),
  }
}

test("projects bounded market, pause, order, coverage and external blocker diagnostics", () => {
  const state = createState()
  const symbol = "BTCUSDT"
  const result = createMarketSafetyDiagnostics({
    state,
    symbol,
    reconciliationComplete: true,
    journalDurable: false,
    coverageResult: {
      ok: false,
      errors: [{
        code: "STALE_PRICE",
        reason: "price evidence is stale",
      }],
      data: {
        covered: false,
        failureStage: "PRICE_VALIDATION",
        symbols: [symbol],
        findings: [{
          symbol,
          reason: "STALE_MARKET_PRICE",
          activeQuantity: "1",
          keepQuantity: "0.1",
          sellableQuantity: "0.9",
        }],
        marketPriceEventIds: {
          [symbol]: "coverage-event",
        },
        buyEvidenceSignature: getBuyEvidenceSignatureFromState({
          state,
          symbol,
        }),
      },
    },
    externalBlockers: [
      "BROKER_UNAVAILABLE",
      {
        code: "JOURNAL_NOT_DURABLE",
      },
    ],
  })

  assert.deepEqual(result.safetyInputs, {
    shutdownBuyGateActive: true,
    reconciliationComplete: true,
    journalDurable: false,
  })
  assert.equal(result.pause.reason, "ORDER_SUBMISSION_UNKNOWN")
  assert.equal(result.pause.unresolvedOrderCount, 1)
  assert.equal(result.pause.inMemoryPaused, true)
  assert.equal(result.orders.activeOwnedBuyCount, 0)
  assert.equal(result.marketPrice.available, true)
  assert.equal(result.marketPrice.price, "100")
  assert.equal(result.pendingTransitions.orderReplacement, true)
  assert.equal(result.recoverySellCoverage.findings[0].reason, "STALE_MARKET_PRICE")
  assert.equal(result.recoverySellCoverage.marketPriceEventMatches, false)
  assert.equal(result.recoverySellCoverage.buyEvidenceMatches, true)
  assert.deepEqual(result.externalBlockers, ["BROKER_UNAVAILABLE", "JOURNAL_NOT_DURABLE"])
})
