import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { legacyPositionReducerSharedMarketVolatilityScenario as scenario } from "./scenario.js"

test("RS-008-017 executes shared-market volatility configuration through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production shared-market configuration gate must reject conflicting CG/LPR settings: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "The HSR result must retain the canonical expected configuration outcome.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every independent production configuration assertion must pass.",
  )
})
