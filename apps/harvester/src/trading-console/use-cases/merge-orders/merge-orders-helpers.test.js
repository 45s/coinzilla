import assert from "node:assert/strict"
import test from "node:test"
import { failure, isOpen } from "./merge-orders-helpers.js"

test("failure returns a non-sent structured merge result", () => {
  assert.deepEqual(failure({
    code: "NOT_IMPLEMENTED",
    message: "Manual merge is not implemented.",
  }), {
    ok: false,
    mutationOutcome: "NOT_SENT",
    orderOutcome: "NOT_SENT",
    error: {
      code: "NOT_IMPLEMENTED",
      message: "Manual merge is not implemented.",
    },
  }, "A rejected merge precondition must be represented as a structured non-sent result.")
})

test("open-order predicate accepts only open and partially filled states", () => {
  assert.equal(isOpen({ status: "OPEN" }), true, "Open orders remain eligible for merge evaluation.")
  assert.equal(isOpen({ status: "PARTIALLY_FILLED" }), true, "Partially filled orders retain mergeable remaining quantity.")
  assert.equal(isOpen({ status: "CANCELED" }), false, "Canceled orders must not be considered mergeable.")
})
