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

function assertInvalidOwnership({ order, purpose, ownership, pattern, message }) {
  assert.throws(
    () => validateAggressiveSubmissionOwnership({
      order,
      purpose,
      ownership,
    }),
    pattern,
    message,
  )
}


test("rejects missing and mismatched Aggressive strategy ownership", () => {
  const valid = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_BUY",
    positionId: "position-1",
  }
  assertInvalidOwnership({
    order: {
      side: "BUY",
    },
    purpose: "GRID_BUY",
    pattern: /explicit strategy and Position ownership/,
    message: "Missing ownership must fail closed.",
  })
  assertInvalidOwnership({
    order: {
      side: "BUY",
    },
    purpose: "GRID_BUY",
    ownership: {
      ...valid,
      strategyId: StrategyId.COIN_GRABBER,
    },
    pattern: /strategy and purpose must match/,
    message: "A foreign strategy identity must be rejected.",
  })
  assertInvalidOwnership({
    order: {
      side: "SELL",
    },
    purpose: "GRID_BUY",
    ownership: valid,
    pattern: /purpose must match its canonical order side/,
    message: "BUY ownership cannot authorize a SELL.",
  })
})

test("rejects malformed Position and inventory-lot ownership identifiers", () => {
  const valid = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_BUY",
    positionId: "position-1",
  }
  assertInvalidOwnership({
    order: {
      side: "BUY",
    },
    purpose: "GRID_BUY",
    ownership: {
      ...valid,
      positionId: " ",
    },
    pattern: /valid positionId/,
    message: "Blank Position identities must be rejected.",
  })
  assertInvalidOwnership({
    order: {
      side: "BUY",
    },
    purpose: "GRID_BUY",
    ownership: {
      ...valid,
      inventoryLotId: "lot-1",
    },
    pattern: /must not contain an originating inventoryLotId/,
    message: "A GRID_BUY cannot claim an originating inventory lot.",
  })
})
