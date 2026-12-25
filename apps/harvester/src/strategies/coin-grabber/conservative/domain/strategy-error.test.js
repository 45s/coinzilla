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

  assert.equal(error.name, "ConservativeStrategyError")
  assert.equal(error.code, CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_OUTCOME_MISMATCH)
  assert.equal(error.context.symbol, "ADAUSDT")
  assert.equal(error.cause, cause)
})

test("creates cause-free Conservative errors and rejects invalid diagnostic data", () => {
  const error = createConservativeStrategyError({
    code: CONSERVATIVE_STRATEGY_ERROR_CODES.SUBMISSION_BLOCKER_EXPLANATION_MISSING,
    message: "Conservative submission blocker explanation is missing.",
  })

  assert.ok(error instanceof ConservativeStrategyError)
  assert.equal(error.cause, undefined)
  assert.deepEqual(error.context, {})
  assert.throws(() => new ConservativeStrategyError({ code: "INVALID",
message: "invalid" }), /one of/)
  assert.throws(() => new ConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_OUTCOME_MISMATCH,
message: "" }), /non-empty/)
  assert.throws(() => new ConservativeStrategyError({ code: CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_CYCLE_OUTCOME_MISMATCH,
message: "invalid",
context: [] }), /context must be an object/)
})
