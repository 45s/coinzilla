import assert from "node:assert/strict"
import test from "node:test"

import {
  createHealthProbeFailure,
  describeErrorChain,
  describeProcessError,
  logHealthFailure,
  logHealthSuccess,
  normalizeDiagnosticCode,
  throwHealthProbeFailures,
} from "./ledger-storage-health-errors.js"

test("normalizes only useful diagnostic codes", () => {
  assert.equal(normalizeDiagnosticCode(" E11000 "), " E11000 ")
  assert.equal(normalizeDiagnosticCode(11000), "11000")
  assert.equal(normalizeDiagnosticCode(Number.NaN), null)
  assert.equal(normalizeDiagnosticCode("  "), null)
  assert.equal(normalizeDiagnosticCode(null), null)
})

test("describes an empty and nested provider error chain", () => {
  assert.deepEqual(describeErrorChain(undefined), [])
  const root = Object.assign(new Error("mongodb://user:secret@host/db?token=abc"), {
    code: 11000,
    cause: Object.assign(new Error("password=hidden"), {
      errors: [new Error("nested provider failure")],
    }),
  })
  const chain = describeErrorChain(root)

  assert.equal(chain.length, 3)
  assert.equal(chain[0].code, "11000")
  assert.ok(chain[0].message.includes("[REDACTED_MONGODB_URI]"))
  assert.ok(chain[1].message.includes("password=[REDACTED]"))
  assert.equal(chain[2].message, "nested provider failure")
  assert.equal(describeProcessError(undefined).message, "Unknown Ledger provider error")
})

test("caps error chains to ten entries", () => {
  let error = new Error("level 11")
  for (let index = 10; index > 0; index -= 1) {
    error = Object.assign(new Error(`level ${index}`), { cause: error })
  }

  assert.equal(describeErrorChain(error).length, 10)
})

test("uses an explicit health probe error code when supplied", () => {
  const error = createHealthProbeFailure({
    operation: "delete",
    code: "LEDGER_CUSTOM_PROBE_FAILURE",
    providerName: "sqlite",
  })

  assert.equal(error.code, "LEDGER_CUSTOM_PROBE_FAILURE")
  assert.equal(error.operation, "delete")
})

test("combines probe and cleanup failures without losing either cause", () => {
  const probeError = new Error("probe failed")
  const cleanupError = new Error("cleanup failed")

  assert.throws(() => throwHealthProbeFailures({
    probeError: null,
    cleanupError,
  }), (error) => error === cleanupError)
  assert.throws(() => throwHealthProbeFailures({
    probeError,
    cleanupError: null,
  }), (error) => error === probeError)
  assert.throws(() => throwHealthProbeFailures({
    probeError,
    cleanupError,
  }), (error) => (
    error.code === "LEDGER_MONGODB_HEALTH_PROBE_CLEANUP_FAILED" &&
    error.cause instanceof AggregateError
  ))
})

test("health diagnostic logging is best-effort when logger methods throw", () => {
  const logger = {
    error() {
      throw new Error("error logger unavailable")
    },
    info() {
      throw new Error("info logger unavailable")
    },
  }

  assert.doesNotThrow(() => logHealthFailure({
    logger,
    error: new Error("probe failed"),
    operation: "create",
  }))
  assert.doesNotThrow(() => logHealthSuccess({
    logger,
    databaseName: "ledger",
    latencyMs: 1,
    collections: [],
  }))
})
