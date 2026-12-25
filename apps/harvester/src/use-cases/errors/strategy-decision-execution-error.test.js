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

  assert.equal(error.name, "StrategyDecisionExecutionError", "Strategy decision failures must expose their owning error type.")
  assert.equal(error.code, STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_OUTCOME_NOT_ACKNOWLEDGED, "Strategy decision failures must preserve their stable execution error code.")
  assert.equal(error.context.clientOrderId, "client-order-1", "Strategy decision failures must preserve safe order identity context.")
  assert.equal(error.cause, cause, "Strategy decision failures must preserve the original submission failure as cause.")
})

test("supports cause-free strategy decision errors and rejects invalid diagnostic data", () => {
  const error = new StrategyDecisionExecutionError({
    code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.PENDING_ORDER_OWNERSHIP_CONFLICT,
    message: "Pending order ownership conflicts with the submitted strategy.",
  })

  assert.equal(error.cause, undefined, "Cause-free strategy decision errors must not fabricate an underlying cause.")
  assert.deepEqual(error.context, {}, "Strategy decision errors without context must expose an empty safe context.")
  assert.throws(
    () => new StrategyDecisionExecutionError({
      code: "INVALID",
      message: "invalid",
    }),
    /one of/,
    "Strategy decision errors must reject codes outside the owned error-code catalogue.",
  )
  assert.throws(
    () => new StrategyDecisionExecutionError({
      code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.PENDING_ORDER_OWNERSHIP_CONFLICT,
      message: "",
    }),
    /non-empty/,
    "Strategy decision errors must reject an empty diagnostic message.",
  )
  assert.throws(
    () => new StrategyDecisionExecutionError({
      code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.PENDING_ORDER_OWNERSHIP_CONFLICT,
      message: "invalid",
      context: [],
    }),
    /context must be an object/,
    "Strategy decision errors must reject non-object diagnostic context.",
  )
})
