import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { validateAggressiveSubmissionOwnership } from "./submission-ownership.js"

test("validates GRID_SELL ownership against the originating inventory lot", () => {
  const ownership = validateAggressiveSubmissionOwnership({
    order: {
      side: "SELL",
    },
    purpose: "GRID_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      purpose: "GRID_SELL",
      positionId: "position-1",
      inventoryLotId: "lot-1",
    },
  })
  assert.deepEqual(ownership, {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "position-1",
    purpose: "GRID_SELL",
    inventoryLotId: "lot-1",
  })
})

test("rejects LPR cycle ownership from Aggressive grid submissions", () => {
  assert.throws(() => validateAggressiveSubmissionOwnership({
    order: {
      side: "BUY",
    },
    purpose: "GRID_BUY",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      purpose: "GRID_BUY",
      positionId: "position-1",
      cycleId: "lpr-cycle-1",
    },
  }), /must not contain an LPR cycleId/)
})
