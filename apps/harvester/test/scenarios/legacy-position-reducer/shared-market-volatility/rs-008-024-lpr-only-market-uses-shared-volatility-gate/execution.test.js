import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-008-024 executes its shared-market volatility safety contract through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  assert.equal(
    result.output?.passed,
    true,
    `Shared-market volatility policy must preserve independent safety gates and ownership: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(result.output.expected, scenario.then)
  assert.ok(result.output.assertions.length > 0 &&
    result.output.assertions.every(({ passed }) => passed))
})
