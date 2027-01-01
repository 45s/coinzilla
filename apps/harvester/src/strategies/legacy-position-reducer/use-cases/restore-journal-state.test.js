import assert from "node:assert/strict"
import test from "node:test"
import {
  assertLegacyPositionReducerJournalReplayDeferred,
  replayLegacyPositionReducerFill,
  resolveLegacyPositionReducerJournalStrategyId,
  prepareLegacyPositionReducerJournalReplayItem,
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


test("LPR resolves its legacy recovery purpose and cycle ownership", () => {
  assert.equal(
    resolveLegacyPositionReducerJournalStrategyId({
      item: { purpose: "RECOVERY_SELL",
cycleId: "cycle-1" },
    }),
    "legacy-position-reducer",
  )
  assert.equal(
    resolveLegacyPositionReducerJournalStrategyId({
      item: { purpose: "RECOVERY_SELL" },
    }),
    undefined,
  )
})

test("LPR owns its legacy replay metadata preparation", () => {
  assert.deepEqual(
    prepareLegacyPositionReducerJournalReplayItem({
      item: { fillId: "fill-1" },
      matchingOrder: { positionId: "position-1",
cycleId: "cycle-1",
purpose: "RECOVERY_BUY" },
      strategyId: "legacy-position-reducer",
    }),
    {
      fillId: "fill-1",
      strategyId: "legacy-position-reducer",
      purpose: "RECOVERY_BUY",
      positionId: "position-1",
      cycleId: "cycle-1",
    },
  )
})
