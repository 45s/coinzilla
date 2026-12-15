import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-004-016: zero versus nonzero makerPercent selects LIMIT_MAKER versus LIMIT independently of fee role", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production SELL policy must match the independent fee/filter/order oracle: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.output,
    scenario.then.cases,
    "HSR must compare the production SELL decision and exact plan with the independently authored Then oracle.",
  )
  assert.equal(
    result.output.assertions.length,
    1,
    "The sell-decision executor must return exactly one named production-policy assertion.",
  )
  assert.equal(
    result.output.assertions[0].name,
    "production SELL decision, fee reserve and exchange readiness match the canonical scenario oracle",
    "The assertion must identify the SELL decision contract rather than a runner implementation detail.",
  )
  assert.equal(
    result.output.assertions[0].passed,
    true,
    "The production SELL decision must satisfy every expected fee, filter, order and allocation value.",
  )
})
