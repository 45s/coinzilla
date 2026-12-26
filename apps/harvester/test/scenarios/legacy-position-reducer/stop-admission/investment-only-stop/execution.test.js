import assert from "node:assert/strict"
import test from "node:test"

import { executeWithHsr } from "../../../shared/hsr.js"
import { legacyPositionReducerStopAdmissionScenario as scenario } from "./scenario.js"

test("RS-009-001: sticky STOP blocks BUY spending while preserving reconciliation and eligible first SELL", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `Production BUY, reconciliation and SELL admission must preserve sticky STOP semantics: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must retain the canonical STOP scenario Then oracle.",
  )
  const { scenarioId, ...actualBusinessState } = result.output.output
  assert.equal(
    scenarioId,
    scenario.id,
    "The production executor must preserve the canonical scenario identity.",
  )
  assert.deepEqual(
    actualBusinessState,
    scenario.then,
    "Production BUY/SELL admission must match the exact canonical investment-only STOP outcome.",
  )
  assert.ok(
    result.output.assertions.some((assertion) =>
      assertion.name === "production BUY/SELL evaluators preserve investment-only STOP semantics" &&
      assertion.passed),
    "The independent production BUY/SELL admission assertion must pass.",
  )
})
