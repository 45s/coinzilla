import assert from "node:assert/strict"
import test from "node:test"

import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createSellAction } from "./transition-sell-action.js"

test("SELL action construction preserves the profitability floor and rounds to market tick", () => {
  const action = createSellAction({
    sellDecision: {
      decision: {
        outcome: "SUBMIT",
      },
      orderIntent: {
        side: "SELL",
        quantity: "3",
        plan: {
          price: "10.05",
        },
      },
    },
    snapshot: {
      cycleState: {
        positionId: "position-1",
        cycleId: "cycle-1",
      },
    },
    marketPrice: {
      price: "10.11",
    },
    marketMetadata: {
      tradingRules: {
        constraints: [{
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: {
            amount: "0.1",
          },
        }],
      },
    },
    minProfit: "0.25",
  })

  assert.equal(action.price, "10.2")
  assert.equal(action.plan.minProfit, "0.25")
  assert.equal(action.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(action.positionId, "position-1")
  assert.equal(action.cycleId, "cycle-1")
})

test("SELL action construction does not create an action for a non-submit decision", () => {
  assert.equal(createSellAction({
    sellDecision: {
      decision: {
        outcome: "HOLD",
      },
    },
    snapshot: {},
    marketPrice: {},
    marketMetadata: {},
    minProfit: "0.25",
  }), undefined)
})
