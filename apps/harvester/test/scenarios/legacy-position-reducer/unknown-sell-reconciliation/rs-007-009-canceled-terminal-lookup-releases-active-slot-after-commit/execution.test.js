import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-007-009 executes its identity-scoped UNKNOWN SELL reconciliation contract through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  assert.equal(
    result.output?.passed,
    true,
    `UNKNOWN SELL reconciliation must preserve canonical identity and lifecycle state: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(result.output.expected, scenario.then)
  assert.ok(result.output.assertions.length > 0 &&
    result.output.assertions.every(({ passed }) => passed))
})
