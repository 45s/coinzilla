import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-006-019 executes duplicate terminal mixed-SELL replay through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  assert.equal(
    result.output?.passed,
    true,
    `Duplicate terminal mixed-SELL replay must be an exact no-op: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(result.output.expected, scenario.then)
  assert.ok(result.output.assertions.length > 0 &&
    result.output.assertions.every(({ passed }) => passed))
})
