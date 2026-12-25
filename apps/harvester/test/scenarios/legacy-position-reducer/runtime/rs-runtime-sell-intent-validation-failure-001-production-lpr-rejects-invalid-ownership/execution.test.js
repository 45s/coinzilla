import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001 executes its canonical production LPR runtime behavior through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The real production runtime must satisfy the canonical scenario outcome: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.equal(result.output.businessState.submissionIntentCallbackCount, 1)
  assert.equal(result.output.businessState.submissionIntentFailureClass, "VALIDATION")
  assert.equal(result.output.businessState.submissionIntentRetrySafe, false)
  assert.equal(result.output.businessState.submissionIntentValidationFailureCount, 1)
  assert.equal(result.output.businessState.submissionIntentAppendAttemptCount, 0)
  assert.equal(result.output.businessState.submissionIntentRetryCount, 0)
  assert.equal(result.output.businessState.brokerSubmissionCallCount, 0)
  assert.equal(result.output.businessState.reservationRetained, false)
  assert.match(result.output.businessState.buyAdmissionBlockReason, /^REASON: /)
  assert.match(result.output.buyAdmissionBlockReason, /must not contain an LPR cycleId/)
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must retain the canonical runtime Then oracle.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every independent production runtime assertion must pass.",
  )
})
