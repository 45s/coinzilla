import assert from "node:assert/strict"
import test from "node:test"

import { summarizeShutdownError, summarizeUnresolvedOrder } from "../diagnostics/shutdown-error-summary.js"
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
