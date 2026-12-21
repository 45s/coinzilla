import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-ADA-EXTERNAL-ORDER-BLOCK-001 executes the canonical production LPR no-action decision through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: "RS",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production runtime must preserve the LPR external-order safety decision: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.expected,
    scenario.then,
    "HSR must retain the canonical no-action decision oracle.",
  )
  assert.ok(
    result.output.assertions.length > 0 && result.output.assertions.every(({ passed }) => passed),
    "Every independent production runtime assertion must pass.",
  )

  const diagnostics = result.output.trace.find((step) => step.id === "diagnostics-1")?.outputs ?? []
  assert.ok(diagnostics.length > 0,
    "The production no-action scenario must expose the LPR decision diagnostics.")
  const configuration = diagnostics.find((record) =>
    record.message === "LPR_ORDER_TRACE diagnostics.configuration")
  assert.equal(configuration?.level, "warn")
  assert.equal(configuration?.outcome, "ENABLED")
  assert.ok(diagnostics.every((record) => record.level !== "debug"),
    `DEBUG_LPR_SELL_ORDER=enabled must promote DEBUG traces; DEBUG records: ${JSON.stringify(diagnostics.filter((record) => record.level === "debug"))}`)
  assert.ok(diagnostics.some((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.output" &&
    record.buyDecision?.outcome === "WAIT" &&
    record.buyDecision?.reasonCode === "RECONCILIATION_INCOMPLETE"),
  "The visible BUY decision trace must explain the exact reconciliation blocker.")
})
