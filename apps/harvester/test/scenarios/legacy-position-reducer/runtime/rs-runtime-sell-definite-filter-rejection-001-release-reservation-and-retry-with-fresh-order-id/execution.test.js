import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-SELL-DEFINITE-FILTER-REJECTION-001 executes its canonical production LPR runtime behavior through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production LPR runtime must recover only from the definite rejection and satisfy the canonical scenario: ${JSON.stringify({ assertions: result.output?.assertions,
    submissionRecovery: result.output?.output?.submissionRecovery })}`,
  )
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
