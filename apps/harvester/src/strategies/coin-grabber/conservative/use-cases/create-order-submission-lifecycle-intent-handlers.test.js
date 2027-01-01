import assert from "node:assert/strict"
import test from "node:test"
import { createSubmissionLifecycleCallbacks } from "./create-order-submission-lifecycle-intent-handlers.js"

test("composes the public pending, acknowledged, deferred and validation callbacks", () => {
  const callbacks = createSubmissionLifecycleCallbacks({})

  assert.deepEqual(Object.keys(callbacks).sort(), [
    "onAcknowledgedOrder",
    "onOrderValidationFailure",
    "onPendingOrder",
    "onSubmissionDeferred",
  ], "The intent-handler module must expose the complete lifecycle callback contract.")
  for (const callback of Object.values(callbacks)) {
    assert.equal(typeof callback, "function", "Each lifecycle callback must be callable.")
  }
})
