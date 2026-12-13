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

test("rejects missing, mismatched and malformed Aggressive ownership", () => {
  const valid = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_BUY",
    positionId: "position-1",
  }
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order: {
        side: "BUY",
      },
      purpose: "GRID_BUY",
    }),
    /explicit strategy and Position ownership/,
    "Missing ownership must fail closed.",
  )
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order: {
        side: "BUY",
      },
      purpose: "GRID_BUY",
      ownership: {
        ...valid,
        strategyId: StrategyId.COIN_GRABBER,
      },
    }),
    /strategy and purpose must match/,
    "A foreign strategy identity must be rejected.",
  )
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order: {
        side: "SELL",
      },
      purpose: "GRID_BUY",
      ownership: valid,
    }),
    /purpose must match its canonical order side/,
    "BUY ownership cannot authorize a SELL.",
  )
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order: {
        side: "BUY",
      },
      purpose: "GRID_BUY",
      ownership: {
        ...valid,
        positionId: " ",
      },
    }),
    /valid positionId/,
    "Blank Position identities must be rejected.",
  )
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order: {
        side: "BUY",
      },
      purpose: "GRID_BUY",
      ownership: {
        ...valid,
        inventoryLotId: "lot-1",
      },
    }),
    /must not contain an originating inventoryLotId/,
    "A GRID_BUY cannot claim an originating inventory lot.",
  )
})
