import assert from "node:assert/strict"
import test from "node:test"
import { SystemCustomError } from "@coinzilla/utils"
import { createOperationalStateStoreError } from "./file-store-shared.js"

test("uses a typed operational-state error and preserves its cause", () => {
  const cause = new Error("filesystem unavailable")
  const error = createOperationalStateStoreError({
    message: "Unable to append operational state",
    code: "DURABLE_FACTS_WRITE_FAILED",
    cause,
  })
  assert.ok(error instanceof SystemCustomError,
    "Operational-state failures must use the shared system error contract.")
  assert.equal(error.name, "OperationalStateStoreError",
    "The error must identify the operational-state store boundary.")
  assert.equal(error.code, "DURABLE_FACTS_WRITE_FAILED",
    "The error must preserve its stable failure code.")
  assert.equal(error.cause, cause,
    "The typed error must preserve the underlying filesystem failure.")
})
