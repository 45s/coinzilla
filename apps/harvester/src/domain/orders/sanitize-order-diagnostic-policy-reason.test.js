import assert from "node:assert/strict"
import test from "node:test"
import { sanitizeOrderDiagnosticRecord } from "./sanitize-order-diagnostic.js"

test("preserves the final execution reason and separate original policy reason", () => {
  const record = {
    message: "LPR_ORDER_TRACE runtime.transition.result",
    reasonCode: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    reason: "REASON: BUY submission blocked by account safety rule USER_DATA_RECONCILIATION_REQUIRED (blockerId=account-blocker-1).",
    policyReasonCode: "BUY_TRANCHE_ELIGIBLE",
    policyReason: "REASON: The original BUY policy decision was eligible.",
  }

  assert.deepEqual(sanitizeOrderDiagnosticRecord(record), record,
    "The final gate must own the primary reason while the earlier policy explanation remains separately visible.")
})


test("preserves safe blocker identifiers but still rejects credential assignments", () => {
  const safe = sanitizeOrderDiagnosticRecord({
    message: "LPR_ORDER_TRACE runtime.transition.result",
    reason: "REASON: Account safety blocker blockerId=account-blocker-1 is active.",
  })
  assert.equal(safe.reason,
    "REASON: Account safety blocker blockerId=account-blocker-1 is active.")

  const unsafe = sanitizeOrderDiagnosticRecord({
    message: "LPR_ORDER_TRACE runtime.transition.result",
    reason: "REASON: Account safety blocker blockerId=account-blocker-1 apiKey=secret-value is active.",
  })
  assert.equal(unsafe.reason, undefined,
    "Credential-like assignments must remain excluded from diagnostic text.")
})
