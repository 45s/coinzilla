import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-004-009: legacy profit cannot subsidize a recovery loss even when the combined cycle is profitable", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The independent recovery, legacy and combined profitability gates must match the canonical outcome: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.output,
    scenario.then,
    "HSR must compare the production profitability result with the independently calculated canonical Then oracle.",
  )
  assert.equal(
    result.output.assertions.length,
    1,
    "The profitability executor must return its independent named business assertion.",
  )
  assert.equal(
    result.output.assertions[0].name,
    "independent profitability gates match the canonical scenario outcome",
    "The assertion must identify the exact independent profitability contract.",
  )
  assert.equal(
    result.output.assertions[0].passed,
    true,
    "The independently calculated profitability result must satisfy the canonical oracle.",
  )
})
