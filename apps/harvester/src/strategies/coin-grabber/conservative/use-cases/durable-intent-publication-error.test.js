import assert from "node:assert/strict"
import test from "node:test"
import {
  CONSERVATIVE_DURABLE_INTENT_ERROR_CODES,
  ConservativeDurableIntentPublicationError,
  createConservativeDurableIntentPublicationError,
} from "./durable-intent-publication-error.js"

test("preserves typed durable-intent failure identity, reason, context, and cause", () => {
  const cause = new Error("Journal append failed")
  const error = new ConservativeDurableIntentPublicationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED,
    message: "Durable cancellation intent could not be flushed.",
    context: {
      eventName: "harvester.order_cancellation_requested",
      symbol: "ADAUSDT",
      clientOrderId: "shutdown-buy-1",
    },
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    explanation: "REASON: The Journal did not confirm durable cancellation intent; broker cancellation was not attempted.",
    cause,
  })

  assert.equal(error.name, "ConservativeDurableIntentPublicationError", "The failure must expose its owning Conservative error type.")
  assert.equal(error.code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED, "The failure must expose its stable operation-specific code.")
  assert.equal(error.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The failure must preserve the workflow decision reason.")
  assert.equal(error.explanation, "REASON: The Journal did not confirm durable cancellation intent; broker cancellation was not attempted.", "The failure must retain its operator-readable explanation.")
  assert.equal(error.context.symbol, "ADAUSDT", "The failure context must identify the affected market.")
  assert.equal(error.context.clientOrderId, "shutdown-buy-1", "The failure context must identify the affected order.")
  assert.equal(error.cause, cause, "The typed failure must preserve the original Journal failure as its cause.")
})

test("factory creates typed durable-intent errors and rejects invalid diagnostic contracts", () => {
  const error = createConservativeDurableIntentPublicationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_UNAVAILABLE,
    message: "Journal write-only flush is unavailable.",
    explanation: "REASON: No write-only Journal flush capability is configured.",
  })

  assert.ok(error instanceof ConservativeDurableIntentPublicationError, "The factory must return the owning custom error type.")
  assert.equal(error.cause, undefined, "A missing lower-level failure must not receive a fabricated cause.")
  assert.deepEqual(error.context, { explanation: "REASON: No write-only Journal flush capability is configured." }, "The error must retain its explanation in safe structured context.")
  assert.throws(
    () => createConservativeDurableIntentPublicationError({
      code: "INVALID",
      message: "invalid",
    }),
    /one of/,
    "The error factory must reject codes outside its stable code catalogue.",
  )
  assert.throws(
    () => createConservativeDurableIntentPublicationError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED,
      message: "invalid",
      explanation: "missing prefix",
    }),
    /start with REASON/,
    "The error factory must reject explanations that do not use the required REASON prefix.",
  )
})

test("supports cause-free errors without optional workflow reason or explanation", () => {
  const error = createConservativeDurableIntentPublicationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_UNAVAILABLE,
    message: "Journal write-only flush capability is unavailable.",
    context: { eventName: "harvester.order_cancellation_requested" },
  })

  assert.equal(error.cause, undefined, "A missing lower-level error must not fabricate a cause.")
  assert.equal(error.reasonCode, undefined, "A workflow reason must remain absent when the caller has no decision contract.")
  assert.equal(error.explanation, undefined, "An explanation must remain absent when it was not supplied.")
  assert.deepEqual(error.context, { eventName: "harvester.order_cancellation_requested" }, "The error must retain only the supplied safe context.")
})

