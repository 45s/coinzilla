import assert from "node:assert/strict"
import test from "node:test"
import {
  CONSERVATIVE_STRATEGY_ERROR_CODES,
  ConservativeStrategyError,
  createConservativeStrategyError,
} from "./strategy-error.js"

test("preserves Conservative strategy error identity, context, and cause", () => {
  const cause = new Error("recovery cycle projection failed")
  const error = new ConservativeStrategyError({
    code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_OUTCOME_MISMATCH,
    message: "Conservative recovery-cycle outcome is inconsistent.",
    context: { symbol: "ADAUSDT" },
    cause,
  })

  assert.equal(error.name, "ConservativeStrategyError", "Conservative failures must expose the Conservative-owned error type.")
  assert.equal(error.code, CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_OUTCOME_MISMATCH, "Conservative failures must preserve their stable strategy error code.")
  assert.equal(error.context.symbol, "ADAUSDT", "Conservative failures must preserve safe symbol context.")
  assert.equal(error.cause, cause, "Conservative failures must preserve the original recovery failure as cause.")
})

test("creates cause-free Conservative errors and rejects invalid diagnostic data", () => {
  const error = createConservativeStrategyError({
    code: CONSERVATIVE_STRATEGY_ERROR_CODES.SUBMISSION_BLOCKER_EXPLANATION_MISSING,
    message: "Conservative submission blocker explanation is missing.",
  })

  assert.ok(error instanceof ConservativeStrategyError, "The Conservative error factory must return the Conservative-owned structured error type.")
  assert.equal(error.cause, undefined, "Cause-free Conservative errors must not fabricate an underlying cause.")
  assert.deepEqual(error.context, {}, "Conservative errors without context must expose an empty safe context.")
  assert.throws(
    () => new ConservativeStrategyError({
      code: "INVALID",
      message: "invalid",
    }),
    /one of/,
    "Conservative strategy errors must reject codes outside the owned error-code catalogue.",
  )
  assert.throws(
    () => new ConservativeStrategyError({
      code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_OUTCOME_MISMATCH,
      message: "",
    }),
    /non-empty/,
    "Conservative strategy errors must reject an empty diagnostic message.",
  )
  assert.throws(
    () => new ConservativeStrategyError({
      code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_OUTCOME_MISMATCH,
      message: "invalid",
      context: [],
    }),
    /context must be an object/,
    "Conservative strategy errors must reject non-object diagnostic context.",
  )
})
