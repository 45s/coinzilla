import assert from "node:assert/strict"
import test from "node:test"
import {
  createScenarioGraphExecutionPayload,
  executeWithHsr,
} from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-GRAPH-002 verifies every required concurrent-order graph path through HSR", async () => {
  for (const subcase of scenario.subcases) {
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
      `Production runtime must satisfy ${subcase.id}: ${JSON.stringify(result.output?.assertions)}`,
    )
    const actualBusinessState = result.output.businessState ?? result.output.output
    assert.ok(
      actualBusinessState && typeof actualBusinessState === "object",
      `${subcase.id} must expose the actual production business state.`,
    )
    for (const [key, expected] of Object.entries(subcase.then)) {
      assert.equal(
        actualBusinessState[key],
        expected,
        `${subcase.id} must satisfy Then field "${key}".`,
      )
    }
    assert.ok(
      Array.isArray(result.output.assertions) &&
        result.output.assertions.length > 0 &&
        result.output.assertions.every((assertion) => assertion.passed === true),
      `${subcase.id} must return passing independent production assertions.`,
    )
    for (const assertionName of [
      "every simulated broker fill is applied exactly once to the production Portfolio",
      "every production Portfolio fill retains its registered strategy and Position ownership",
      "production Portfolio Positions retain non-negative quantity and cost basis",
    ]) {
      assert.ok(
        result.output.assertions.some((assertion) =>
          assertion.name === assertionName && assertion.passed === true),
        `${subcase.id} must prove accounting invariant: ${assertionName}.`,
      )
    }
  }
})
