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

  assert.equal(error.name, "ConservativeOrderSubmissionLifecycleError")
  assert.equal(error.code, CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.ORDER_INTENT_NOT_DURABLE)
  assert.equal(error.context.clientOrderId, "client-order-1")
  assert.equal(error.cause, cause)
})

test("creates cause-free Conservative lifecycle errors and rejects invalid diagnostic data", () => {
  const error = createConservativeOrderSubmissionLifecycleError({
    code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.DURABLE_JOURNAL_FLUSH_CAPABILITY_MISSING,
    message: "Conservative submission evidence requires durable Journal flushing.",
  })

  assert.ok(error instanceof ConservativeOrderSubmissionLifecycleError)
  assert.equal(error.cause, undefined)
  assert.deepEqual(error.context, {})
  assert.throws(() => new ConservativeOrderSubmissionLifecycleError({ code: "INVALID",
message: "invalid" }), /one of/)
  assert.throws(() => new ConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.ORDER_INTENT_NOT_DURABLE,
message: "" }), /non-empty/)
  assert.throws(() => new ConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.ORDER_INTENT_NOT_DURABLE,
message: "invalid",
context: [] }), /context must be an object/)
})
