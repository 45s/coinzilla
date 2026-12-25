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

  assert.equal(error.name, "AggressiveStrategyError")
  assert.equal(error.code, AGGRESSIVE_STRATEGY_ERROR_CODES.MARKET_METADATA_UNAVAILABLE)
  assert.equal(error.context.symbol, "ADAUSDT")
  assert.equal(error.cause, cause)
})

test("creates cause-free Aggressive errors and rejects invalid diagnostic data", () => {
  const error = createAggressiveStrategyError({
    code: AGGRESSIVE_STRATEGY_ERROR_CODES.GRID_TRANSITION_UNAVAILABLE,
    message: "Aggressive grid transition is unavailable.",
  })

  assert.ok(error instanceof AggressiveStrategyError)
  assert.equal(error.cause, undefined)
  assert.deepEqual(error.context, {})
  assert.throws(() => new AggressiveStrategyError({ code: "INVALID",
message: "invalid" }), /one of/)
  assert.throws(() => new AggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.MARKET_METADATA_UNAVAILABLE,
message: "" }), /non-empty/)
  assert.throws(() => new AggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.MARKET_METADATA_UNAVAILABLE,
message: "invalid",
context: [] }), /context must be an object/)
})
