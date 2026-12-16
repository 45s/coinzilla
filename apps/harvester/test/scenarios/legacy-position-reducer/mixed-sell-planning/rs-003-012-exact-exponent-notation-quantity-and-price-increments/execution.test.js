import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-003-012 executes the exponent-notation TradingRules boundary through HSR", async () => {
  assert.equal(scenario.executable, true, "The canonical exact-decimal scenario must be executable.")
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  assert.equal(
    result.output?.passed,
    true,
    `The production SELL planner must preserve exponent-notation quantity and exact tick/step alignment: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must retain the canonical exact-decimal business oracle.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every production SELL planner assertion must pass.",
  )
})
