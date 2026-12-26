import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test(`${scenario.id} executes its canonical Conservative scenario through HSR`, async () => {
  const result = await executeWithHsr({
    strategyId: "CG-conservative",
    scenario,
  })

  assert.equal(result.output?.passed, true, JSON.stringify(result.output, null, 2))
  assert.ok(
    Array.isArray(result.output?.assertions) &&
      result.output.assertions.length > 0 &&
      result.output.assertions.every(({ passed }) => passed === true),
    JSON.stringify(result.output?.assertions, null, 2),
  )
})
