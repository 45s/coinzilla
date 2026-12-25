import assert from "node:assert/strict"
import test from "node:test"
import {
  createOperationalStateIntegrityError,
  OperationalStateIntegrityError,
} from "./operational-state-integrity-error.js"

test("preserves typed Operational State integrity details and original cause", () => {
  const cause = new Error("record digest mismatch")
  const error = new OperationalStateIntegrityError({
    code: "HARVESTER_OPERATIONAL_STATE_DIGEST_MISMATCH",
    message: "Operational State record digest does not match.",
    context: { sequence: "4" },
    cause,
  })

  assert.equal(error.name, "OperationalStateIntegrityError")
  assert.equal(error.code, "HARVESTER_OPERATIONAL_STATE_DIGEST_MISMATCH")
  assert.equal(error.context.sequence, "4")
  assert.equal(error.cause, cause)
})

test("creates cause-free integrity errors and validates their diagnostic contract", () => {
  const error = createOperationalStateIntegrityError({
    code: "HARVESTER_OPERATIONAL_STATE_SEQUENCE_INVALID",
    message: "Operational State sequence is invalid.",
  })

  assert.ok(error instanceof OperationalStateIntegrityError)
  assert.equal(error.cause, undefined)
  assert.deepEqual(error.context, {})
  assert.throws(() => new OperationalStateIntegrityError({ code: "",
message: "invalid" }), /non-empty/)
  assert.throws(() => new OperationalStateIntegrityError({ code: "CODE",
message: "" }), /non-empty/)
  assert.throws(() => new OperationalStateIntegrityError({ code: "CODE",
message: "invalid",
context: [] }), /context must be an object/)
})
