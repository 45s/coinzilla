import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterJournalReplayAdapters } from "./create-harvester-journal-replay-adapters.js"

test("rejects Aggressive journal facts from the Conservative recovery replay adapter", () => {
  const adapters = createHarvesterJournalReplayAdapters()
  assert.throws(() => adapters.replayFill({
    item: {
      strategyId: "coin-grabber",
      purpose: "GRID_BUY",
    },
    fill: {
      side: "BUY",
    },
    state: {},
  }), /Aggressive journal replay is not supported/)
})

test("defers LPR SELL replay unless its mixed-allocation evidence is persisted", () => {
  const adapters = createHarvesterJournalReplayAdapters()
  assert.throws(() => adapters.replayFill({
    item: {
      strategyId: "legacy-position-reducer",
      purpose: "RECOVERY_SELL",
      clientOrderId: "lpr-sell-1",
    },
    fill: {
      side: "SELL",
    },
    state: {},
  }), /SELL fill cannot be restored without persisted mixed-sell allocation evidence|Journal replay is deferred/)
})
