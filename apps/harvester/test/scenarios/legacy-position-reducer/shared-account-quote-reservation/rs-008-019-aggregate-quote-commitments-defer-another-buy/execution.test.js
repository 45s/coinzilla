import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-008-019 executes its shared CG/LPR account reservation contract through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  assert.equal(
    result.output?.passed,
    true,
    `Shared CG/LPR account commitments must preserve strategy ownership and prevent double-spend/oversell: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(result.output.expected, scenario.then)
  assert.ok(result.output.assertions.length > 0 &&
    result.output.assertions.every(({ passed }) => passed))
})
