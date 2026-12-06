import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-006-018 executes canonical mixed-SELL fill accounting through HSR", async () => {
  assert.equal(scenario.executable, true, "The migrated scenario must preserve its executable status.")
  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
  })
  assert.equal(result.output?.passed, true, `Production mixed-SELL accounting must satisfy the canonical contract: ${JSON.stringify(result.output?.assertions)}`)
  assert.deepEqual(result.output.expected, scenario.then, "HSR must retain the canonical mixed-SELL Then oracle.")
  assert.ok(result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed), "Every independent mixed-SELL accounting assertion must pass.")
})
