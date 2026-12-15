import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-LINEA-PRODUCTION-CONFIG-SELL-001 executes the operator-maintained LPR configuration through HSR and submits its first SELL", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })

  assert.equal(
    result.output?.passed,
    true,
    `The production BUY-fill event must submit the profitable SELL for ${scenario.id}: ${JSON.stringify(result.output?.assertions)}`,
  )
  assert.deepEqual(
    result.output.businessState,
    scenario.then,
    "The actual runtime business state must match the canonical Then contract.",
  )
  assert.ok(
    result.output.assertions.some((assertion) =>
      assertion.name === "simulation broker acknowledges exactly one order" &&
      assertion.passed === true),
    "The confirmed BUY-fill event must be the event that submits the first SELL.",
  )
})
