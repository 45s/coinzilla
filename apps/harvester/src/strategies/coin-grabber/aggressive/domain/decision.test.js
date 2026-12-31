import assert from "node:assert/strict"
import test from "node:test"
import { createAggressiveDecision } from "./decision.js"

test("explains an Aggressive decision blocker with its stable reason code", () => {
  const decision = createAggressiveDecision({
    marketPrice: {
      symbol: "BTCUSDT",
      price: "100",
    },
    blockers: ["AGGRESSIVE_GRID_STATE_REQUIRED"],
  })

  assert.equal(decision.action, "NO_ACTION",
    "A blocked Aggressive evaluation must not create an executable action.")
  assert.equal(decision.reasonCode, "AGGRESSIVE_GRID_STATE_REQUIRED",
    "The first domain blocker must remain the stable decision reason code.")
  assert.match(decision.reason, /grid state is unavailable/,
    "The decision explanation must describe the actual missing grid state.")
})

test("describes an eligible Aggressive order plan without converting it into an order", () => {
  const decision = createAggressiveDecision({
    marketPrice: {
      symbol: "BTCUSDT",
      price: "100",
    },
    blockers: [],
    modeState: {
      mode: "GRID",
      threshold: "0.5",
      activeBuyCostBasis: "10",
      activeBaseQuantity: "1",
      enteredRecovery: false,
      resumedGrid: false,
    },
    buyPlanState: {
      orders: [{
        price: "99",
        quantity: "1",
      }],
      totalReservedQuote: "99",
      remainingBudget: "1",
      skippedLevels: [],
    },
    sellPlanState: {
      plans: [],
      coverage: {},
    },
  })

  assert.equal(decision.reasonCode, "ORDER_PLANS_READY",
    "An eligible plan must be described without being submitted.")
  assert.match(decision.reason, /Order plans are ready/,
    "The decision explanation must distinguish eligible plans from blockers.")
})
