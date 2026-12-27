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

  assert.equal(error.name, "OperationalStateIntegrityError", "Operational State failures must expose their owning error type.")
  assert.equal(error.code, "HARVESTER_OPERATIONAL_STATE_DIGEST_MISMATCH", "Operational State failures must preserve the stable diagnostic code.")
  assert.equal(error.context.sequence, "4", "Operational State failures must preserve safe record-sequence context.")
  assert.equal(error.cause, cause, "Operational State failures must preserve the original integrity failure as cause.")
})

test("creates cause-free integrity errors and validates their diagnostic contract", () => {
  const error = createOperationalStateIntegrityError({
    code: "HARVESTER_OPERATIONAL_STATE_SEQUENCE_INVALID",
    message: "Operational State sequence is invalid.",
  })

  assert.ok(error instanceof OperationalStateIntegrityError, "The Operational State error factory must return its owning structured error type.")
  assert.equal(error.cause, undefined, "Cause-free Operational State errors must not fabricate an underlying cause.")
  assert.deepEqual(error.context, {}, "Operational State errors without context must expose an empty safe context.")
  assert.throws(
    () => new OperationalStateIntegrityError({
      code: "",
      message: "invalid",
    }),
    /non-empty/,
    "Operational State integrity errors must reject an empty stable error code.",
  )
  assert.throws(
    () => new OperationalStateIntegrityError({
      code: "CODE",
      message: "",
    }),
    /non-empty/,
    "Operational State integrity errors must reject an empty diagnostic message.",
  )
  assert.throws(
    () => new OperationalStateIntegrityError({
      code: "CODE",
      message: "invalid",
      context: [],
    }),
    /context must be an object/,
    "Operational State integrity errors must reject non-object diagnostic context.",
  )
})
