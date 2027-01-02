import assert from "node:assert/strict"
import test from "node:test"

import { summarizeShutdownDiagnosticValue, summarizeShutdownError, summarizeUnresolvedOrder } from "./shutdown-error-summary.js"
import { summarizeShutdownError as summarizeCompatibilityError } from "../shutdown-diagnostics.js"

test("keeps the legacy shutdown summary entry point compatible", () => {
  assert.equal(summarizeCompatibilityError, summarizeShutdownError, "The compatibility entry point must resolve to the extracted error summarizer.")
})

test("summarizes unresolved orders using safe canonical identity and quantity fields", () => {
  const summary = summarizeUnresolvedOrder({
    market: { symbol: "DOGEUSDT" },
    side: "SELL",
    clientOrderId: "h-current-1",
    brokerOrderId: "2107781",
    status: "PARTIALLY_FILLED",
    executedQuantity: { amount: "12.5" },
    originalQuantity: { amount: "20" },
    rawBrokerPayload: { secret: "must-not-be-copied" },
  })

  assert.deepEqual(summary, {
    symbol: "DOGEUSDT",
    side: "SELL",
    clientOrderId: "h-current-1",
    brokerOrderId: "2107781",
    status: "PARTIALLY_FILLED",
    executedQuantity: "12.5",
    originalQuantity: "20",
  }, "Shutdown diagnostics must retain actionable order identity without copying raw broker payloads.")
})

test("retains bounded strategy market-safety evidence in the final shutdown error summary", () => {
  const marketSafetyDiagnostics = Object.freeze({
    recoverySellCoverage: Object.freeze({
      resultOk: false,
      covered: false,
      failureReason: "MARKET_PRICE_REFRESH_TIMEOUT",
      currentMarketPriceEventId: 911,
    }),
    orders: Object.freeze({
      ownershipUnverifiedActiveOrderCount: 1,
      ownershipUnverifiedActiveOrders: Object.freeze([Object.freeze({
        clientOrderId: "harvester-order-1",
        brokerOrderId: "broker-order-1",
        side: "BUY",
        status: "UNKNOWN",
      })]),
    }),
  })
  const error = Object.assign(new AggregateError([], "Conservative shutdown safety is unproven"), {
    code: "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN",
    shutdownDiagnostics: Object.freeze({
      strategyId: "COIN_GRABBER",
      markets: Object.freeze([Object.freeze({
        symbol: "DOGEUSDT",
        blockers: Object.freeze(["RECOVERY_SELL_COVERAGE:MARKET_PRICE_REFRESH_TIMEOUT"]),
        marketSafetyDiagnostics,
        shutdownSafetyRevision: 42,
        marketRevision: 17,
        failure: Object.freeze({
          failureCode: "MARKET_PRICE_REFRESH_TIMEOUT",
          failureReason: "FRESH_PRICE_NOT_RECEIVED",
          retryable: true,
        }),
      })]),
    }),
  })

  const summary = summarizeShutdownError({ error })

  assert.deepEqual(summary.shutdownDiagnostics, error.shutdownDiagnostics,
    "The final process-wide shutdown summary must preserve the bounded strategy-owned safety evidence and exact revisions.")
})


test("summarizes nested shutdown errors with stable codes and bounded message depth", () => {
  const cause = Object.assign(new Error("broker disconnected"), {
    code: "BROKER_CONNECTION_CLOSED",
  })
  const error = Object.assign(new Error("shutdown phase failed", { cause }), {
    code: "SHUTDOWN_PHASE_FAILED",
    recoveryFailure: { stage: "BROKER_DISCONNECT" },
  })

  assert.deepEqual(summarizeShutdownError({ error }), {
    name: "Error",
    code: "SHUTDOWN_PHASE_FAILED",
    failureStage: "BROKER_DISCONNECT",
    message: "shutdown phase failed",
    stack: error.stack.slice(0, 8192),
    cause: {
      name: "Error",
      code: "BROKER_CONNECTION_CLOSED",
      failureStage: null,
      message: "broker disconnected",
      stack: cause.stack.slice(0, 8192),
    },
  }, "Shutdown diagnostics must preserve the immediate cause and stable failure identity.")
})


test("preserves actionable participant blockers and redacts sensitive nested values", () => {
  const error = Object.assign(new Error("strategy shutdown safety could not be proven"), {
    code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
    strategyBlockers: [{
      strategyId: "LEGACY_POSITION_REDUCER",
      status: "UNSAFE",
      markets: [{
        symbol: "DOGEUSDT",
        blockers: [{
          code: "RECOVERY_SELL_COVERAGE_UNPROVEN",
          reason: "No authoritative recovery SELL coverage",
          expectedState: "SAFE_TO_SHUTDOWN",
          actualState: "UNSAFE",
          diagnosticInput: { apiKey: "never-log-this",
            orderCount: 2 },
        }],
      }],
    }],
    shutdownDiagnostics: {
      strategyId: "LEGACY_POSITION_REDUCER",
      participantId: "lpr:DOGEUSDT",
      markets: [{
        symbol: "DOGEUSDT",
        blockers: ["RECOVERY_SELL_COVERAGE_UNPROVEN"],
        failure: {
          failureCode: "RECOVERY_SELL_COVERAGE_UNPROVEN",
        },
      }],
    },
  })

  const summary = summarizeShutdownError({ error })

  assert.equal(summary.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
  assert.equal(summary.strategyId, "LEGACY_POSITION_REDUCER")
  assert.equal(
    summary.strategyBlockers[0].markets[0].blockers[0].code,
    "RECOVERY_SELL_COVERAGE_UNPROVEN",
  )
  assert.equal(
    summary.strategyBlockers[0].markets[0].blockers[0].diagnosticInput.apiKey,
    "[REDACTED]",
  )
  assert.equal(
    summary.strategyBlockers[0].markets[0].blockers[0].diagnosticInput.orderCount,
    2,
  )
})


test("bounds cyclic Error causes inside nested diagnostic snapshots", () => {
  const error = new Error("cyclic diagnostic cause")
  error.cause = error

  const summary = summarizeShutdownDiagnosticValue({
    value: { failure: error },
  })

  assert.equal(summary.failure.name, "Error")
  assert.equal(JSON.stringify(summary).includes("[MAX_DEPTH]"), true)
  assert.ok(JSON.stringify(summary).length < 10_000)
})
