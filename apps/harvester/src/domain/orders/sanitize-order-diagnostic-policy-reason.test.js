import assert from "node:assert/strict"
import test from "node:test"
import { sanitizeOrderDiagnosticRecord } from "./sanitize-order-diagnostic.js"

test("preserves the final execution reason and separate original policy reason", () => {
  const record = {
    message: "LPR_ORDER_TRACE runtime.transition.result",
    reasonCode: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    reason: "REASON: BUY submission blocked by an account-wide safety rule.",
    policyReasonCode: "BUY_TRANCHE_ELIGIBLE",
    policyReason: "REASON: The original BUY policy decision was eligible.",
  }

  assert.deepEqual(sanitizeOrderDiagnosticRecord(record), record,
    "The final gate must own the primary reason while the earlier policy explanation remains separately visible.")
})
