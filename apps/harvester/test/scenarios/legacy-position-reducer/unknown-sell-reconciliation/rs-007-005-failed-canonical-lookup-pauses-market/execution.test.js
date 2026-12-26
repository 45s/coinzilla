import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-007-005 executes failed UNKNOWN SELL reconciliation and market pause through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  assert.equal(
    result.output?.passed,
    true,
    `A failed UNKNOWN SELL lookup must pause the market and preserve identity-scoped reconciliation: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(result.output.expected, scenario.then)
  assert.ok(result.output.assertions.length > 0 &&
    result.output.assertions.every(({ passed }) => passed))
})
