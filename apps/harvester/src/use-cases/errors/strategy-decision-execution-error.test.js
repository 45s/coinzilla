import assert from "node:assert/strict"
import test from "node:test"
import {
  STRATEGY_DECISION_EXECUTION_ERROR_CODES,
  StrategyDecisionExecutionError,
} from "./strategy-decision-execution-error.js"

test("preserves strategy decision execution error identity, context, and cause", () => {
  const cause = new Error("submission outcome was not acknowledged")
  const error = new StrategyDecisionExecutionError({
    code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_OUTCOME_NOT_ACKNOWLEDGED,
    message: "Durable strategy submission outcome was not acknowledged.",
    context: { clientOrderId: "client-order-1" },
    cause,
  })

  assert.equal(error.name, "StrategyDecisionExecutionError")
  assert.equal(error.code, STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_OUTCOME_NOT_ACKNOWLEDGED)
  assert.equal(error.context.clientOrderId, "client-order-1")
  assert.equal(error.cause, cause)
})

test("supports cause-free strategy decision errors and rejects invalid diagnostic data", () => {
  const error = new StrategyDecisionExecutionError({
    code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.PENDING_ORDER_OWNERSHIP_CONFLICT,
    message: "Pending order ownership conflicts with the submitted strategy.",
  })

  assert.equal(error.cause, undefined)
  assert.deepEqual(error.context, {})
  assert.throws(() => new StrategyDecisionExecutionError({ code: "INVALID",
message: "invalid" }), /one of/)
  assert.throws(() => new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.PENDING_ORDER_OWNERSHIP_CONFLICT,
message: "" }), /non-empty/)
  assert.throws(() => new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.PENDING_ORDER_OWNERSHIP_CONFLICT,
message: "invalid",
context: [] }), /context must be an object/)
})
