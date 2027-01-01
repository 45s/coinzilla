import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsr } from "../../shared/hsr.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { gridLifecycleScenario as scenario } from "./scenario.js"

test("GRID-LIFECYCLE-001 executes the production Grid runtime through HSR", async () => {
  const result = await executeWithHsr({
    strategyId: StrategyId.GRID,
    scenario,
  })

  assert.equal(result.output?.passed, true,
    `Grid lifecycle must satisfy the Farmzilla behavior oracle: ${JSON.stringify(result.output?.assertions)}`)
  assert.deepEqual(result.output.businessState.initialBuyPrices, ["14", "12", "10"])
  assert.deepEqual(result.output.businessState.pairedSell, {
    side: "SELL",
    price: "16",
    quantity: "1.41",
  })
  assert.deepEqual(result.output.businessState.pairedBuy, {
    side: "BUY",
    price: "14",
    quantity: "1.42",
  })
  assert.deepEqual(result.output.businessState.shutdown, {
    stopped: true,
    canceledOrders: 3,
    cancelCalls: 1,
    activeOrdersAfterStop: 0,
  })
})
