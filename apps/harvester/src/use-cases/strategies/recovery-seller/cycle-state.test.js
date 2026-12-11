import assert from "node:assert/strict"
import test from "node:test"

import { createLegacyPositionReducerTransitionCycleState } from "./cycle-state.js"

test("preserves canonical LPR cycle identity while adding market routing context", () => {
  const cycleState = createLegacyPositionReducerTransitionCycleState({
    marketId: "market:ZROUSDT",
    cycleId: "cycle-1",
    positionId: "position-1",
  })

  assert.equal(cycleState.marketId, "market:ZROUSDT",
    "the application cycle state must retain its market routing identity")
  assert.equal(cycleState.cycleId, "cycle-1",
    "the domain cycle identity must be preserved")
  assert.equal(cycleState.positionId, "position-1",
    "the owned Position identity must be preserved")
  assert.equal(cycleState.status, "ACCUMULATING",
    "a new cycle must begin in the canonical accumulating state")
})
