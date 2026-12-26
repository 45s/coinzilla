import assert from "node:assert/strict"
import test from "node:test"

import { describeProcessError } from "./describe-process-error.js"

test("process error descriptions redact MongoDB URI credentials while retaining DNS cause diagnostics", () => {
  const dnsFailure = new Error("DNS resolution failed for _mongodb._tcp.cluster0.example.com")
  const providerFailure = new Error(
    "Unable to connect using mongodb+srv://ledger-user:super-secret@cluster0.example.com/ledger",
    { cause: dnsFailure },
  )
  providerFailure.code = "DB_PROVIDER_ERROR"

  const description = describeProcessError(providerFailure)
  const serialized = JSON.stringify(description)
  assert.equal(description.code, "DB_PROVIDER_ERROR", "The stable provider failure code must remain available")
  assert.equal(description.cause.message, dnsFailure.message, "The nested DNS failure must remain available for diagnosis")
  assert.match(description.stack, /Unable to connect/, "The redacted stack must remain available for protected diagnostics")
  assert.equal(serialized.includes("super-secret"), false, "MongoDB URI passwords must be redacted from process diagnostics")
  assert.equal(serialized.includes("ledger-user"), false, "MongoDB URI usernames must be redacted from process diagnostics")
  assert.equal(serialized.includes("cluster0.example.com"), true, "The safe DNS hostname must remain available to diagnose SRV configuration")
})

test("describes AggregateError members recursively", () => {
  const rootCause = new Error("journal flush failed")
  const aggregate = new AggregateError([rootCause], "startup cleanup failed")

  const description = describeProcessError(aggregate)

  assert.equal(description.name, "AggregateError", "Aggregate errors must retain their concrete type")
  assert.equal(description.message, "startup cleanup failed", "Aggregate errors must retain their message")
  assert.equal(description.errors.length, 1, "Every aggregate member must be represented")
  assert.equal(description.errors[0].message, "journal flush failed", "Aggregate members must retain their messages")
})

test("converts non-Error thrown values into a diagnostic message", () => {
  assert.deepEqual(
    describeProcessError("unexpected rejection"),
    { message: "unexpected rejection" },
    "Non-Error values must remain diagnosable without assuming Error properties",
  )
})
