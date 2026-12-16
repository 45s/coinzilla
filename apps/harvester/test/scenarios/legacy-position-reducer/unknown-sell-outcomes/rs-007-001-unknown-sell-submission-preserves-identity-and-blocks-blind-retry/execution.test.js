import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-007-001 executes unknown SELL outcome and no-blind-retry behavior through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `An unknown SELL outcome must retain identity/reservation and block blind retry: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must preserve the canonical RS-007 independent business oracle.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every unknown-outcome and no-blind-retry production assertion must pass.",
  )
})
