import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../../shared/hsr.js"
import { scenario } from "./scenario.js"

test("RS-RUNTIME-LINEA-PRODUCTION-CONFIG-SELL-001 executes the real startHarvester BUY-fill event and submits its first profitable SELL", async () => {
  const result = await executeWithHsr({
    strategyId: "legacy-position-reducer",
    scenario,
  })
  const execution = result.output
  const output = execution?.output

  assert.equal(
    execution?.passed,
    true,
    `The real startHarvester BUY-fill event must submit the profitable SELL for ${scenario.id}: ${JSON.stringify({
      diagnostics: result.diagnostics,
      output: execution,
    })}`,
  )
  assert.equal(output.productionAssertionsPass, true)
  assert.deepEqual(
    output.orders,
    scenario.then.orders,
    "The production runtime must submit the exact independently specified BUY and SELL orders.",
  )
  assert.deepEqual(
    output.buyFill,
    scenario.then.buyCommission,
    "The canonical BUY Fill must preserve the configured gross quantity and actual base-asset commission.",
  )
  assert.equal(output.action.side, "SELL")
  assert.equal(output.action.price, scenario.then.orders[1].price)
  assert.equal(output.action.quantity, scenario.then.orders[1].quantity)
  assert.equal(output.sellSubmittedByBuyFillEvent, true,
    "The confirmed BUY-fill user-data event itself must submit the first recovery SELL.")
  assert.equal(output.sellRemainedSingleAndUnrepricedAfterMarketTick, true)
  assert.equal(output.buySubmissionCallCount, 1)
  assert.equal(output.sellSubmissionCallCount, 1)
  assert.equal(output.brokerSubmissionCallCount, 2)
  assert.equal(output.reservedSellCycle, true)
  assert.equal(output.userDataQueueDrained, true)
  assert.ok(
    Number(output.action.price) > Number(scenario.input.marketPrice),
    "A market price below the profitability floor must leave a profitable resting SELL, not suppress it.",
  )

  for (const assertionName of [
    "the canonical BUY Fill records the configured base-asset commission exactly",
    "the BUY-fill user-data event submits the profitable resting SELL before any later market tick",
    "the SELL intent is recorded before broker acknowledgement",
    "the SELL outcome is recorded after broker acknowledgement",
  ]) {
    assert.ok(
      execution.assertions.some((assertion) =>
        assertion.name === assertionName && assertion.passed),
      `Production HSR assertion failed: ${assertionName}`,
    )
  }
})
