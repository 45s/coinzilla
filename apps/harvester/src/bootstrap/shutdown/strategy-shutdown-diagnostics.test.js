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
          cause: Object.assign(new Error("nested refresh cause"), {
            cause: Object.assign(new Error("deepest refresh cause"), {
              cause: new Error("fourth refresh cause"),
            }),
          }),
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
  assert.equal(record.failureMessage.length, 240)
  assert.equal(record.safetySnapshot.markets[0].blockers.length, 10)
  assert.equal(record.safetySnapshot.markets[0].pendingOrders.length, 10)
  assert.ok(record.safetySnapshot.markets[0].blockers[0].message.length <= 240)
  assert.equal(record.failureReason, "MARKET_PRICE_REFRESH_TIMEOUT")
  assert.equal(record.retryable, true)
  assert.equal(record.failureTimeoutMs, 600000)
  assert.equal(record.cause.code, "MARKET_STREAM_TIMEOUT")
  assert.equal(record.cause.reason, "NO_FRESH_EVENT")
  assert.equal(record.cause.cause.cause.cause.truncated, true)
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


const marketSafetyEvidence = {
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
    findings: Object.keys(Array.from({ length: 12 })).map((index) => ({
      symbol: "DOGEUSDT",
      reason: `RECOVERY_SELL_COVERAGE_UNVERIFIED_${index}`,
      requiredQuantity: "398",
      committedQuantity: "0",
    })),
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
  unsafeReason: "apiKey=super-secret",
  unsupportedValue: Symbol("diagnostic"),
  propertyOverflow: Object.fromEntries(Object.keys(Array.from({ length: 42 })).map((index) => [
    `field${index}`,
    Number(index),
  ])),
  deepDetails: {
    level1: {
      level2: {
        level3: {
          level4: "must-be-truncated",
        },
      },
    },
  },
}

test("preserves bounded Conservative market safety evidence through the strategy failure snapshot", () => {
  const record = createStrategyShutdownDiagnosticRecord({
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    participant: { strategyId: "CG_coinGrabber" },
    status: "FAILED",
    safetySnapshot: [{
      symbol: "DOGEUSDT",
      status: "UNSAFE",
      blockers: ["RECOVERY_SELL_COVERAGE_UNVERIFIED"],
      marketSafetyDiagnostics: marketSafetyEvidence,
    }],
  })

  const [market] = record.safetySnapshot.markets
  assert.equal(market.marketSafetyDiagnostics.recoverySellCoverage.failureReason,
    "MARKET_PRICE_REFRESH_TIMEOUT")
  assert.equal(market.marketSafetyDiagnostics.recoverySellCoverage.currentMarketPriceEventId, 911)
  assert.equal(market.marketSafetyDiagnostics.marketPrice.price, "0.05027000")
  assert.equal(market.marketSafetyDiagnostics.orders.activeOwnedSellOrders[0].brokerOrderId, "784978")
  assert.equal(market.marketSafetyDiagnostics.apiKey, undefined,
    "Sensitive diagnostic keys must be removed while preserving operational evidence.")
  assert.equal(market.marketSafetyDiagnostics.unsafeReason, "apiKey=[REDACTED]")
  assert.equal(market.marketSafetyDiagnostics.unsupportedValue, "Symbol(diagnostic)")
  assert.equal(Object.keys(market.marketSafetyDiagnostics.propertyOverflow).length, 40,
    "Nested diagnostic objects must remain bounded by property count.")
  assert.equal(market.marketSafetyDiagnostics.recoverySellCoverage.findings.length, 10,
    "Nested diagnostic arrays must remain bounded.")
  assert.equal(market.marketSafetyDiagnostics.deepDetails.level1.level2.level3.level4,
    "[DIAGNOSTIC_DEPTH_LIMIT]",
    "Nested diagnostic objects must remain bounded by depth.")
})
test("emits failed participant diagnostics at warning level while retaining debug diagnostics", () => {
  const records = {
    debug: [],
    warn: [],
  }
  logStrategyShutdownDiagnostic({
    logger: {
      debug: (record) => records.debug.push(record),
      warn: (record) => records.warn.push(record),
    },
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    participant: { strategyId: "CG_coinGrabber" },
    status: "FAILED",
    safetySnapshot: [{
      symbol: "ADAUSDT",
      blockers: ["JOURNAL_NOT_DURABLE"],
    }],
  })

  assert.equal(records.debug.length, 1)
  assert.equal(records.warn.length, 1)
  assert.equal(records.warn[0].safetySnapshot.markets[0].blockers[0], "JOURNAL_NOT_DURABLE")
})


test("contains diagnostic projection and logger failures so shutdown remains unaffected", () => {
  assert.doesNotThrow(() => logStrategyShutdownDiagnostic({
    logger: {
      debug() {
        throw new Error("debug logger unavailable")
      },
      warn() {
        throw new Error("warning logger unavailable")
      },
    },
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    status: "FAILED",
  }))

  assert.doesNotThrow(() => logStrategyShutdownDiagnostic({
    logger: {},
    diagnosticEvent: "PARTICIPANT_WAIT_FAILED",
    status: "FAILED",
    now() {
      throw new Error("clock unavailable")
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
    safetySnapshot: [{
      symbol: "LINKUSDT",
      blockers: ["JOURNAL_NOT_DURABLE"],
    }],
  })
  assert.equal(records.length, 1)
  assert.equal(records[0].safetySnapshot.markets[0].blockers[0], "JOURNAL_NOT_DURABLE")
})


test("preserves readable text for non-object shutdown diagnostic shapes", () => {
  const record = createStrategyShutdownDiagnosticRecord({
    safetySnapshot: {
      error: "safety snapshot unavailable",
      markets: [
        "market snapshot unavailable",
        {
          symbol: "ADAUSDT",
          blockers: [],
          pendingOrders: ["order identity unavailable"],
        },
      ],
    },
  })

  assert.equal(record.safetySnapshot.error, "safety snapshot unavailable")
  assert.equal(record.safetySnapshot.markets[0], "market snapshot unavailable")
  assert.equal(record.safetySnapshot.markets[1].pendingOrders[0], "order identity unavailable")
})
