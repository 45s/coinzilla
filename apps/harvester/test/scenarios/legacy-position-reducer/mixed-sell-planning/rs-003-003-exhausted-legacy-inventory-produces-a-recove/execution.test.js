import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-003-003 executes canonical mixed-SELL planning through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
  })
  assert.equal(result.output?.passed, true, `Production mixed-SELL planning must satisfy the canonical contract: ${JSON.stringify(result.output?.assertions)}`)
  assert.deepEqual(result.output.expected, scenario.then, "HSR must retain the canonical mixed-SELL planning Then oracle.")
  assert.ok(result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed), "Every independent mixed-SELL planning assertion must pass.")
})
