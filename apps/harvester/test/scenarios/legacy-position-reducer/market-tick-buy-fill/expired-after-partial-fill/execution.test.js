import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsrAndAssertBuyLifecycleGraph } from "../assert-buy-lifecycle-graph.js"
import { legacyPositionReducerGraphBuyLifecycle008Scenario as scenario } from "./scenario.js"

test("RS-RUNTIME-GRAPH-008 proves rs buy expires after a partial fill through the production Harvester runtime", async () => {
  const { finalBusinessState, finalBuyOrder } = await executeWithHsrAndAssertBuyLifecycleGraph({
    scenario,
    expectedEvents:
      [
        "MARKET_TICK",
        "BUY_PARTIAL_FILL",
        "BUY_EXPIRED"
      ],
    expectedFills:
      [
        {
          "quantity": "40",
          "quoteQuantity": "39.88"
        }
      ],
    terminalNodeId: "buy-expired-after-partial-fill",
    expectedBrokerFillCount: 1,
  })
  assert.equal(finalBusinessState.positionQuantities[0], "40", "Portfolio quantity must include only confirmed BUY fills.")
  assert.equal(finalBusinessState.positionSpentAmounts[0], "39.88", "Portfolio cost basis must equal the sum of actual fill quote quantities.")
  assert.equal(finalBuyOrder.status, "EXPIRED", "The production BUY order must retain the expected lifecycle status.")
  assert.equal(finalBuyOrder.executedQuantity, "40", "Terminal reconciliation must retain the previously confirmed 40 ARB execution.")
  const activeSells = finalBusinessState.orders.filter((order) =>
    order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  assert.equal(activeSells.length, 1,
    "The confirmed 40 ARB inventory must retain exactly one active recovery SELL.")
  assert.equal(activeSells[0].quantity, "41",
    "The active recovery SELL must continue to cover the confirmed 40 ARB inventory.")
})
