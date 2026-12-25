import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-SELL-INTENT-PERSISTENCE-FAILURE-001 executes its canonical production LPR runtime behavior through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The real production runtime must satisfy the canonical scenario outcome: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.equal(result.output.businessState.submissionIntentFailureClass, "PERSISTENCE",
    "A typed storage error returned by the store append must remain a persistence failure.")
  assert.equal(result.output.businessState.submissionIntentRetrySafe, true,
    "The injected append failure is transient and explicitly retry-safe; LPR must still STOP rather than auto-retry an uncommitted intent.")
  assert.equal(result.output.businessState.submissionIntentAppendAttemptCount, 1,
    "The failed durable SELL intent must be appended exactly once.")
  assert.equal(result.output.businessState.submissionIntentRetryCount, 0,
    "A failed durable SELL intent must not be retried or resubmitted with a duplicate identity.")
  assert.match(result.output.businessState.buyAdmissionBlockReason, /^REASON: /,
    "The account STOP must expose an explicit human-readable REASON.")
  assert.match(result.output.buyAdmissionBlockReason, /Simulated SELL submission-intent persistence failure/,
    "The STOP REASON must include the actual persistence failure detail.")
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
