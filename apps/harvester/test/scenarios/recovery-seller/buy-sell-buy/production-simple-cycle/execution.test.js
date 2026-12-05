import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import scenario from "./scenario.js"

test(scenario.test.title, async () => {
  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
    runId: "run-rs-production-simple-cycle-hsr",
  })

  assert.equal(
    result.output?.passed,
    true,
    `The real Recovery Seller BUY → SELL → next BUY business cycle must satisfy its independent assertions: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.output,
    scenario.then,
    "HSR must verify the actual production cycle result against the canonical scenario Then contract.",
  )
  assert.ok(
    result.output.assertions.some((assertion) =>
      assertion.name === "BUY Fill append precedes Portfolio publication" &&
      assertion.passed),
    "The production BUY Fill must be durably acknowledged before its Portfolio projection is published.",
  )
  assert.ok(
    result.output.assertions.some((assertion) =>
      assertion.name === "mixed-SELL append precedes both accounting projection commits" &&
      assertion.passed),
    "The mixed SELL accounting projections must commit only after the durable reconciliation fact.",
  )
})
