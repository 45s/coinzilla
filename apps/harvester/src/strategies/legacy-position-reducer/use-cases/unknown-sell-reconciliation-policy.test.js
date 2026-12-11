import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { canReconcileLegacyPositionReducerUnknownSell } from "./unknown-sell-reconciliation-policy.js"

test("allows canonical reconciliation only for an LPR SELL", () => {
  assert.equal(
    canReconcileLegacyPositionReducerUnknownSell({
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      order: {
        side: "SELL",
      },
    }),
    true,
    "An LPR SELL with UNKNOWN outcome must be reconciled before cancellation or replacement.",
  )
  assert.equal(
    canReconcileLegacyPositionReducerUnknownSell({
      strategyId: StrategyId.COIN_GRABBER,
      order: {
        side: "SELL",
      },
    }),
    false,
    "Coin Grabber SELL policies must not be routed through LPR reconciliation.",
  )
  assert.equal(
    canReconcileLegacyPositionReducerUnknownSell({
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      order: {
        side: "BUY",
      },
    }),
    false,
    "An LPR BUY must not use the LPR unknown-SELL reconciliation policy.",
  )
})
