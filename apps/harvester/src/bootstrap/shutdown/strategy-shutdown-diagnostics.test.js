import assert from "node:assert/strict"
import test from "node:test"

import {
  createStrategyShutdownDiagnosticRecord,
  logStrategyShutdownDiagnostic,
} from "./strategy-shutdown-diagnostics.js"

test("strategy shutdown diagnostics bound safety evidence and failure details", () => {
  const record = createStrategyShutdownDiagnosticRecord({
    shutdownCorrelationId: "shutdown-1",
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    participant: { strategyId: "legacy-position-reducer" },
    status: "FAILED",
    startedAt: 100,
    timeoutMs: 500,
    now: () => 150,
    error: Object.assign(
      new Error("x".repeat(400)),
      {
        code: "E".repeat(150),
        reason: "MARKET_PRICE_REFRESH_TIMEOUT",
        retryable: true,
        timeoutMs: 600000,
        cause: Object.assign(new Error("native refresh cause"), {
          code: "MARKET_STREAM_TIMEOUT",
          reason: "NO_FRESH_EVENT",
        }),
      },
    ),
    safetySnapshot: [{
      strategyId: "legacy-position-reducer",
      status: "BLOCKED",
      blockers: [...Array(20).keys()].map((index) => ({
        code: `BLOCKER_${index}`,
        message: "b".repeat(400),
      })),
      pendingOrders: [...Array(20).keys()].map((index) => ({
        clientOrderId: `ORDER${index}`,
        side: "SELL",
      })),
    }],
  })

  assert.equal(record.elapsedMs, 50)
  assert.equal(record.failureCode.length, 100)
  assert.equal(record.safetySnapshot.markets[0].blockers.length, 10)
  assert.equal(record.safetySnapshot.markets[0].pendingOrders.length, 10)
  assert.ok(record.safetySnapshot.markets[0].blockers[0].message.length <= 240)
  assert.equal(record.failureReason, "MARKET_PRICE_REFRESH_TIMEOUT")
  assert.equal(record.retryable, true)
  assert.equal(record.failureTimeoutMs, 600000)
  assert.equal(record.cause.code, "MARKET_STREAM_TIMEOUT")
  assert.equal(record.cause.reason, "NO_FRESH_EVENT")
})

test("strategy shutdown diagnostic logging is best-effort and cannot interrupt shutdown", () => {
  let logged
  logStrategyShutdownDiagnostic({
    logger: {
      debug: (record) => {
        logged = record
      },
    },
    diagnosticEvent: "PARTICIPANT_WAIT_STARTED",
    participant: { strategyId: "legacy-position-reducer" },
    status: "WAITING",
  })
  assert.equal(logged.strategyId, "legacy-position-reducer")

  assert.doesNotThrow(() => logStrategyShutdownDiagnostic({
    logger: {
      debug: () => {
        throw new Error("logger unavailable")
      },
    },
    diagnosticEvent: "PARTICIPANT_WAIT_STARTED",
    status: "WAITING",
  }))
})


test("preserves bounded Conservative market safety evidence through the strategy failure snapshot", () => {
  const record = createStrategyShutdownDiagnosticRecord({
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    participant: { strategyId: "CG_coinGrabber" },
    status: "FAILED",
    safetySnapshot: [{
      symbol: "DOGEUSDT",
      status: "UNSAFE",
      blockers: ["RECOVERY_SELL_COVERAGE_UNVERIFIED"],
      marketSafetyDiagnostics: {
        safetyInputs: {
          shutdownBuyGateActive: true,
          reconciliationComplete: true,
          journalDurable: true,
        },
        recoverySellCoverage: {
          resultOk: false,
          covered: false,
          failureCode: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
          failureReason: "MARKET_PRICE_REFRESH_TIMEOUT",
          marketPriceEventIdAtCoverage: null,
          currentMarketPriceEventId: 911,
          buyEvidenceMatches: true,
          findings: [{
            symbol: "DOGEUSDT",
            reason: "RECOVERY_SELL_COVERAGE_UNVERIFIED",
            requiredQuantity: "398",
            committedQuantity: "0",
          }],
        },
        marketPrice: {
          available: true,
          price: "0.05027000",
          timestamp: 1798249977,
          eventId: 911,
        },
        pause: {
          durablePaused: false,
          reason: null,
        },
        orders: {
          activeOwnedSellCount: 1,
          activeOwnedSellOrders: [{
            clientOrderId: "recovery-sell-1",
            brokerOrderId: "784978",
            side: "SELL",
            status: "OPEN",
            remainingQuantity: "398",
          }],
        },
        pendingTransitions: {
          recoverySellReplan: false,
        },
        externalBlockers: [],
        apiKey: "must-not-be-logged",
      },
    }],
  })

  const market = record.safetySnapshot.markets[0]
  assert.equal(market.marketSafetyDiagnostics.recoverySellCoverage.failureReason,
    "MARKET_PRICE_REFRESH_TIMEOUT")
  assert.equal(market.marketSafetyDiagnostics.recoverySellCoverage.currentMarketPriceEventId, 911)
  assert.equal(market.marketSafetyDiagnostics.marketPrice.price, "0.05027000")
  assert.equal(market.marketSafetyDiagnostics.orders.activeOwnedSellOrders[0].brokerOrderId, "784978")
  assert.equal(market.marketSafetyDiagnostics.apiKey, undefined,
    "Sensitive diagnostic keys must be removed while preserving operational evidence.")
})

test("emits failed participant diagnostics at warning level while retaining debug diagnostics", () => {
  const records = { debug: [], warn: [] }
  logStrategyShutdownDiagnostic({
    logger: {
      debug: (record) => records.debug.push(record),
      warn: (record) => records.warn.push(record),
    },
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    participant: { strategyId: "CG_coinGrabber" },
    status: "FAILED",
    safetySnapshot: [{ symbol: "ADAUSDT", blockers: ["JOURNAL_NOT_DURABLE"] }],
  })

  assert.equal(records.debug.length, 1)
  assert.equal(records.warn.length, 1)
  assert.equal(records.warn[0].safetySnapshot.markets[0].blockers[0], "JOURNAL_NOT_DURABLE")
})


test("contains diagnostic projection failures so logging cannot interrupt shutdown", () => {
  assert.doesNotThrow(() => logStrategyShutdownDiagnostic({
    logger: {
      debug() {
        throw new Error("must not escape");
      },
      warn() {
        throw new Error("must not escape");
      },
    },
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    status: "FAILED",
    now() {
      throw new Error("clock unavailable");
    },
  }))
})

test("falls back to error logging when warning level is unavailable", () => {
  const records = []
  logStrategyShutdownDiagnostic({
    logger: {
      debug() {},
      error: (record) => records.push(record),
    },
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    status: "FAILED",
    safetySnapshot: [{ symbol: "LINKUSDT", blockers: ["JOURNAL_NOT_DURABLE"] }],
  })
  assert.equal(records.length, 1)
  assert.equal(records[0].safetySnapshot.markets[0].blockers[0], "JOURNAL_NOT_DURABLE")
})
