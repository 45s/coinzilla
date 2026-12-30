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
