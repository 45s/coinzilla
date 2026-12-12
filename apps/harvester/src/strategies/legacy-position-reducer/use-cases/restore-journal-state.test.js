import assert from "node:assert/strict"
import test from "node:test"
import {
  assertLegacyPositionReducerJournalReplayDeferred,
  replayLegacyPositionReducerFill,
} from "./restore-journal-state.js"

test("defers journal replay when an LPR SELL lacks persisted mixed-allocation evidence", () => {
  assert.throws(() => assertLegacyPositionReducerJournalReplayDeferred({
    data: {
      orders: [{
        strategyId: "legacy-position-reducer",
        purpose: "RECOVERY_SELL",
        side: "SELL",
        clientOrderId: "lpr-sell-1",
      }],
      fills: [],
    },
  }), /Journal replay is deferred/)
})

test("never restores an LPR SELL fill without persisted mixed-SELL allocation evidence", () => {
  assert.throws(() => replayLegacyPositionReducerFill({
    item: {
      positionId: "position-1",
    },
    fill: {
      id: "fill-1",
      side: "SELL",
    },
    state: {},
  }), /SELL fill cannot be restored without persisted mixed-sell allocation evidence/)
})
