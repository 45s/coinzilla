import assert from "node:assert/strict"
import test from "node:test"
import { canReconcileLegacyPositionReducerUnknownSell } from "./unknown-sell-reconciliation-policy.js"

test("allows canonical reconciliation only for an LPR-owned SELL", () => {
  assert.equal(canReconcileLegacyPositionReducerUnknownSell({
    strategyId: "legacy-position-reducer",
    order: {
      side: "SELL",
    },
  }), true)
  assert.equal(canReconcileLegacyPositionReducerUnknownSell({
    strategyId: "legacy-position-reducer",
    order: {
      side: "BUY",
    },
  }), false)
  assert.equal(canReconcileLegacyPositionReducerUnknownSell({
    strategyId: "coin-grabber",
    order: {
      side: "SELL",
    },
  }), false)
})
