import assert from "node:assert/strict"
import test from "node:test"
import {
  CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES,
  ConservativeOrderSubmissionLifecycleError,
  createConservativeOrderSubmissionLifecycleError,
} from "./order-submission-lifecycle-error.js"

test("preserves Conservative submission lifecycle error identity, context, and cause", () => {
  const cause = new Error("durable submission intent failed")
  const error = new ConservativeOrderSubmissionLifecycleError({
    code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.ORDER_INTENT_NOT_DURABLE,
    message: "Conservative order intent was not durable.",
    context: { clientOrderId: "client-order-1" },
    cause,
  })

  assert.equal(error.name, "ConservativeOrderSubmissionLifecycleError", "Conservative submission failures must expose their lifecycle-owned error type.")
  assert.equal(error.code, CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.ORDER_INTENT_NOT_DURABLE, "Conservative submission failures must preserve their stable lifecycle error code.")
  assert.equal(error.context.clientOrderId, "client-order-1", "Conservative submission failures must preserve safe order identity context.")
  assert.equal(error.cause, cause, "Conservative submission failures must preserve the original durable-intent failure as cause.")
})

test("creates cause-free Conservative lifecycle errors and rejects invalid diagnostic data", () => {
  const error = createConservativeOrderSubmissionLifecycleError({
    code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.DURABLE_JOURNAL_FLUSH_CAPABILITY_MISSING,
    message: "Conservative submission evidence requires durable Journal flushing.",
  })

  assert.ok(error instanceof ConservativeOrderSubmissionLifecycleError, "The lifecycle error factory must return the Conservative lifecycle-owned structured error type.")
  assert.equal(error.cause, undefined, "Cause-free lifecycle errors must not fabricate an underlying cause.")
  assert.deepEqual(error.context, {}, "Lifecycle errors without context must expose an empty safe context.")
  assert.throws(
    () => new ConservativeOrderSubmissionLifecycleError({
      code: "INVALID",
      message: "invalid",
    }),
    /one of/,
    "Conservative lifecycle errors must reject codes outside their owned error-code catalogue.",
  )
  assert.throws(
    () => new ConservativeOrderSubmissionLifecycleError({
      code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.ORDER_INTENT_NOT_DURABLE,
      message: "",
    }),
    /non-empty/,
    "Conservative lifecycle errors must reject an empty diagnostic message.",
  )
  assert.throws(
    () => new ConservativeOrderSubmissionLifecycleError({
      code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.ORDER_INTENT_NOT_DURABLE,
      message: "invalid",
      context: [],
    }),
    /context must be an object/,
    "Conservative lifecycle errors must reject non-object diagnostic context.",
  )
})
