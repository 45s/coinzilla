import assert from "node:assert/strict"
import test from "node:test"
import {
  createSubmissionFailureCallbacks,
  persistSubmissionEvidence,
} from "./create-order-submission-lifecycle-failure-handlers.js"

test("composes the submission failure callback contract", () => {
  const callbacks = createSubmissionFailureCallbacks({})

  assert.equal(typeof callbacks.onSubmissionFailure, "function", "The failure-handler module must expose the lifecycle failure callback.")
})

test("confirms the Journal write-only flush before reporting submission evidence durable", async () => {
  let flushCalls = 0
  const result = await persistSubmissionEvidence({
    eventPublisher: {
      flushWrites: async () => {
        flushCalls += 1
        return { ok: true,
durable: true }
      },
    },
    publication: { ok: true },
  })

  assert.equal(result, undefined, "A successful durable Journal flush must not return a failure.")
  assert.equal(flushCalls, 1, "Submission evidence must cross the write-only Journal barrier exactly once.")
})
