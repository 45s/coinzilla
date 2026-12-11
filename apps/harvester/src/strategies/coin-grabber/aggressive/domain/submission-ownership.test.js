import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { validateAggressiveSubmissionOwnership } from "./submission-ownership.js"

test("validates Aggressive GRID_BUY ownership without inventing an inventory lot", () => {
  const ownership = validateAggressiveSubmissionOwnership({
    order: { side: "BUY" },
    purpose: "GRID_BUY",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      positionId: "GC-aggressive:ADAUSDT",
      purpose: "GRID_BUY",
    },
  })
  assert.deepEqual(ownership, {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "GC-aggressive:ADAUSDT",
    purpose: "GRID_BUY",
  }, "Aggressive GRID_BUY must retain the market-scoped Position identity without an originating fill lot.")
})

test("requires the originating inventory lot for Aggressive GRID_SELL ownership", () => {
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order: { side: "SELL" },
      purpose: "GRID_SELL",
      ownership: {
        strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
        positionId: "GC-aggressive:ADAUSDT",
        purpose: "GRID_SELL",
      },
    }),
    /inventoryLotId/,
    "An Aggressive GRID_SELL must be tied to the exact originating BUY-fill inventory lot.",
  )
})

test("rejects cross-strategy purposes and LPR cycle metadata", () => {
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order: { side: "SELL" },
      purpose: "RECOVERY_SELL",
      ownership: {
        strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
        positionId: "GC-aggressive:ADAUSDT",
        purpose: "RECOVERY_SELL",
        inventoryLotId: "buy-fill-1",
      },
    }),
    /purpose must match/,
    "Aggressive ownership must not accept Conservative or LPR recovery purpose names.",
  )
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order: { side: "SELL" },
      purpose: "GRID_SELL",
      ownership: {
        strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
        positionId: "GC-aggressive:ADAUSDT",
        purpose: "GRID_SELL",
        inventoryLotId: "buy-fill-1",
        cycleId: "lpr-cycle-1",
      },
    }),
    /cycleId/,
    "Aggressive ownership must not carry LPR-only cycle identity.",
  )
})
