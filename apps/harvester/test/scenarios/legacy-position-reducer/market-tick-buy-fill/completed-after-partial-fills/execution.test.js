import assert from "node:assert/strict"
import test from "node:test"
import { executeWithHsrAndAssertBuyLifecycleGraph } from "../assert-buy-lifecycle-graph.js"
import { legacyPositionReducerGraphBuyLifecycle006Scenario as scenario } from "./scenario.js"

test("RS-RUNTIME-GRAPH-006 proves LPR BUY completes after multiple partial fills through the production Harvester runtime", async () => {
  const { finalBusinessState, finalBuyOrder } = await executeWithHsrAndAssertBuyLifecycleGraph({
    scenario,
    expectedEvents:
      [
        "MARKET_TICK",
        "BUY_PARTIAL_FILL",
        "BUY_PARTIAL_FILL",
        "BUY_FILL"
      ],
    expectedFills:
      [
        {
          "quantity": "40",
          "quoteQuantity": "39.88"
        },
        {
          "quantity": "30",
          "quoteQuantity": "29.91"
        },
        {
          "quantity": "30",
          "quoteQuantity": "29.91"
        }
      ],
    terminalNodeId: "buy-fully-filled-after-partials",
    expectedBrokerFillCount: 3,
  })
  assert.equal(finalBusinessState.positionQuantities[0], "100", "Portfolio quantity must include only confirmed BUY fills.")
  assert.equal(finalBusinessState.positionSpentAmounts[0], "99.7", "Portfolio cost basis must equal the sum of actual fill quote quantities.")
  assert.equal(finalBuyOrder.status, "FILLED", "The production BUY order must retain the expected lifecycle status.")
  assert.equal(finalBuyOrder.executedQuantity, "100", "The final BUY fill must complete the original 100 ARB order after earlier partial executions.")
  const activeSells = finalBusinessState.orders.filter((order) =>
    order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  assert.equal(activeSells.length, 1,
    "The Position must retain exactly one active recovery SELL after the final BUY fill.")
  assert.equal(activeSells[0].quantity, "101",
    "The active SELL must cover 100 confirmed recovery ARB plus the configured 1 ARB legacy slice.")
})
