import assert from "node:assert/strict"
import test from "node:test"
import { SystemCustomError } from "@coinzilla/utils"
import {
  JournalProjectionError,
  JOURNAL_PROJECTION_ERROR_CODES,
} from "./journal-projection-error.js"

test("preserves stable identity, safe context and the original projection cause", () => {
  const cause = new Error("source event is contradictory")
  const error = new JournalProjectionError({
    code: JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
    message: "Journal acknowledgement contradicts its submitted order",
    context: {
      clientOrderId: "client-1",
      operation: "applyAcknowledgement",
    },
    cause,
  })
  assert.ok(error instanceof SystemCustomError,
    "Journal projection failures must use the shared SystemCustomError base.")
  assert.equal(error.name, "JournalProjectionError",
    "The error must retain its owning component name.")
  assert.equal(error.code, JOURNAL_PROJECTION_ERROR_CODES.ORDER_LIFECYCLE_INVALID,
    "The error must expose its stable projection failure code.")
  assert.deepEqual(error.context, {
    clientOrderId: "client-1",
    operation: "applyAcknowledgement",
  }, "The error must retain safe operation context.")
  assert.equal(error.cause, cause,
    "The typed projection error must preserve its original cause.")
})
