import assert from "node:assert/strict"
import test from "node:test"
import {
  AGGRESSIVE_STRATEGY_ERROR_CODES,
  AggressiveStrategyError,
  createAggressiveStrategyError,
} from "./strategy-error.js"

test("preserves Aggressive strategy error identity, context, and cause", () => {
  const cause = new Error("grid state could not be loaded")
  const error = new AggressiveStrategyError({
    code: AGGRESSIVE_STRATEGY_ERROR_CODES.MARKET_METADATA_UNAVAILABLE,
    message: "Aggressive market metadata is unavailable.",
    context: { symbol: "ADAUSDT" },
    cause,
  })

  assert.equal(error.name, "AggressiveStrategyError", "Aggressive failures must expose the Aggressive-owned error type.")
  assert.equal(error.code, AGGRESSIVE_STRATEGY_ERROR_CODES.MARKET_METADATA_UNAVAILABLE, "Aggressive failures must preserve their stable strategy error code.")
  assert.equal(error.context.symbol, "ADAUSDT", "Aggressive failures must preserve safe symbol context.")
  assert.equal(error.cause, cause, "Aggressive failures must preserve the original infrastructure failure as cause.")
})

test("creates cause-free Aggressive errors and rejects invalid diagnostic data", () => {
  const error = createAggressiveStrategyError({
    code: AGGRESSIVE_STRATEGY_ERROR_CODES.GRID_TRANSITION_UNAVAILABLE,
    message: "Aggressive grid transition is unavailable.",
  })

  assert.ok(error instanceof AggressiveStrategyError, "The Aggressive error factory must return the Aggressive-owned structured error type.")
  assert.equal(error.cause, undefined, "Cause-free Aggressive errors must not fabricate an underlying cause.")
  assert.deepEqual(error.context, {}, "Aggressive errors without context must expose an empty safe context.")
  assert.throws(
    () => new AggressiveStrategyError({
      code: "INVALID",
      message: "invalid",
    }),
    /one of/,
    "Aggressive strategy errors must reject codes outside the owned error-code catalogue.",
  )
  assert.throws(
    () => new AggressiveStrategyError({
      code: AGGRESSIVE_STRATEGY_ERROR_CODES.MARKET_METADATA_UNAVAILABLE,
      message: "",
    }),
    /non-empty/,
    "Aggressive strategy errors must reject an empty diagnostic message.",
  )
  assert.throws(
    () => new AggressiveStrategyError({
      code: AGGRESSIVE_STRATEGY_ERROR_CODES.MARKET_METADATA_UNAVAILABLE,
      message: "invalid",
      context: [],
    }),
    /context must be an object/,
    "Aggressive strategy errors must reject non-object diagnostic context.",
  )
})
