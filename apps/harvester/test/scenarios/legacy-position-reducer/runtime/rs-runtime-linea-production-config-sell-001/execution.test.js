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
  assert.equal(result.output.businessState.decisionOutcome, scenario.then.decisionOutcome)
  assert.equal(result.output.businessState.actionSide, scenario.then.actionSide)
  assert.equal(result.output.businessState.actionQuantity, scenario.then.actionQuantity)
  assert.equal(result.output.businessState.submittedOrderCount, scenario.then.submittedOrderCount)
  assert.equal(
    result.output.businessState.reservationMatchesSubmittedOrder,
    scenario.then.reservationMatchesSubmittedOrder,
  )
  assert.deepEqual(
    result.output.businessState.orders,
    scenario.then.orders,
    "The HSR runtime must submit the exact independently specified SELL order.",
  )

  const [sellOrder] = result.output.businessState.orders
  assert.equal(sellOrder.side, "SELL",
    "The first broker submission after the confirmed BUY fill must be a SELL.")
  assert.equal(sellOrder.price, scenario.then.orders[0].price,
    "The resting SELL must use the independently specified profitable limit price.")
  assert.equal(sellOrder.quantity, scenario.then.orders[0].quantity,
    "The resting SELL must use the exact configured recovery-plus-legacy quantity.")
  assert.ok(Number(sellOrder.price) > Number(scenario.input.marketPrice),
    "A market price below the profitability floor must produce a resting SELL, not a skipped SELL or BUY fallback.")
  assert.ok(
    result.output.assertions.some((assertion) =>
      assertion.name === "simulation broker acknowledges exactly one order" &&
      assertion.passed === true),
    "The confirmed BUY-fill event must be the event that submits the first SELL.",
  )
})
