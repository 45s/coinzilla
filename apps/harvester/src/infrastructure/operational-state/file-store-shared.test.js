import assert from "node:assert/strict"
import test from "node:test"
import { SystemCustomError } from "@coinzilla/utils"
import { createOperationalStateStoreError, syncOperationalStateDirectory } from "./file-store-shared.js"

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


test("uses the default operational-state error code when no code is supplied", () => {
  const error = createOperationalStateStoreError({
    message: "Operational State Store failed",
  })
  assert.equal(error.code, "OPERATIONAL_STATE_STORE_FAILED")
  assert.equal(error.cause, undefined)
})

test("skips directory fsync when POSIX mode bits are unavailable", async () => {
  let opened = false
  await syncOperationalStateDirectory({
    store: {
      fileSystem: {
        open: async () => {
          opened = true
        },
      },
    },
    directory: "/tmp/operational-state",
    supportsPosixModeBits: false,
  })
  assert.equal(opened, false)
})
