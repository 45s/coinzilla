import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-001-006 executes its canonical authorization/custody business contract through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production authorization/custody behavior must satisfy the canonical business assertions: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must retain the canonical authorization/custody Then oracle.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every independent production authorization/custody assertion must pass.",
  )
})
