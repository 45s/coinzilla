import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { legacyPositionReducerSimpleCycleScenario as scenario } from "./scenario.js"

test("RS-005-016 executes the configured Legacy Position Reducer BUY-to-SELL-to-next-BUY production cycle through user-data event reconciliation", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The real Legacy Position Reducer BUY → SELL → next BUY business cycle must satisfy its independent assertions: ${JSON.stringify({
      diagnostics: result.diagnostics,
      output: result.output,
    })}`,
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
  for (const assertionName of [
    "outer user-data handler refreshes account custody and submits recovery SELL",
    "BUY-fill event submits the profitable resting SELL while market is below its target",
    "BUY and SELL terminal updates enter the production user-data event workflow",
    "all broker interactions use the deterministic offline broker port",
    "the event workflow does not request an emergency pause",
  ]) {
    assert.ok(
      result.output.assertions.some((assertion) =>
        assertion.name === assertionName && assertion.passed),
      `Production event-driven lifecycle assertion failed: ${assertionName}`,
    )
  }
})
