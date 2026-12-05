import assert from "node:assert/strict"
import test from "node:test"
import {
  createScenarioGraphExecutionPayload,
  executeWithHsr,
} from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-GRAPH-002 executes the concurrent Conservative BUY and Recovery Seller SELL graph path matrix through HSR", async () => {
  const subcase = scenario.subcases.find((item) => item.id === "buy-first-complete")
  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
    input: subcase.input,
    execution: createScenarioGraphExecutionPayload({
      scenario,
      steps: subcase.graphSteps,
    }),
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production runtime must satisfy the graph path business oracle: ${JSON.stringify(result.output?.assertions)}`,
  )
  for (const [key, value] of Object.entries(subcase.then)) {
    assert.equal(result.output.businessState[key], value, `Production graph state must match Then field "${key}".`)
  }
  assert.ok(
    result.output.assertions.length > 0 &&
      result.output.assertions.every(({ passed }) => passed),
    "Every production graph assertion must pass.",
  )
})
