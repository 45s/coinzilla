import assert from "node:assert/strict"
import test from "node:test"
import { subtractDecimal } from "@coinzilla/utils"
import { executeWithHsrAndAssertBuyLifecycleGraph } from "../assert-buy-lifecycle-graph.js"
import { legacyPositionReducerGraphBuyLifecycle005Scenario as scenario } from "./scenario.js"

test("RS-RUNTIME-GRAPH-005 proves LPR BUY receives a second partial fill through the production Harvester runtime", async () => {
  const { finalBusinessState, finalBuyOrder } = await executeWithHsrAndAssertBuyLifecycleGraph({
    scenario,
    expectedEvents:
      [
        "MARKET_TICK",
        "BUY_PARTIAL_FILL",
        "BUY_PARTIAL_FILL"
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
        }
      ],
    terminalNodeId: "buy-partially-filled-again",
    expectedBrokerFillCount: 2,
  })
  assert.equal(finalBusinessState.positionQuantities[0], "70", "Portfolio quantity must include only confirmed BUY fills.")
  assert.equal(finalBusinessState.positionSpentAmounts[0], "69.79", "Portfolio cost basis must equal the sum of actual fill quote quantities.")
  assert.equal(finalBuyOrder.status, "PARTIALLY_FILLED", "The production BUY order must retain the expected lifecycle status.")
  const activeSells = finalBusinessState.orders.filter((order) =>
    order.side === "SELL" && ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  assert.equal(activeSells.length, 1,
    "The Position must retain exactly one active recovery SELL after the second partial BUY fill.")
  assert.equal(activeSells[0].quantity, "71",
    "The single active SELL must cover 70 confirmed recovery ARB plus the configured 1 ARB legacy slice.")
  assert.equal(subtractDecimal({
    left: finalBuyOrder.quantity,
    right: finalBuyOrder.executedQuantity,
  }), "30", "The still-open BUY must retain exactly 30 ARB unfilled after its second partial execution.")
})
