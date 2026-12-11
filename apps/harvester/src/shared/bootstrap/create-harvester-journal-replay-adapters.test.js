import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../domain/strategy-ids.js"
import { createHarvesterJournalReplayAdapters } from "./create-harvester-journal-replay-adapters.js"

test("does not route Aggressive grid fills through Conservative journal accounting", () => {
  const adapters = createHarvesterJournalReplayAdapters()
  assert.throws(
    () => adapters.replayFill({
      item: {
        strategyId: StrategyId.COIN_GRABBER,
        purpose: "AGGRESSIVE_GRID_BUY",
        symbol: "BTCUSDT",
      },
      fill: {},
      sequence: 1,
      market: {},
      state: {},
    }),
    /Aggressive journal replay is not supported by the Conservative recovery adapter/,
  )
})

test("fails closed for unknown strategy identities instead of defaulting to Conservative replay", () => {
  const adapters = createHarvesterJournalReplayAdapters()
  assert.throws(
    () => adapters.replayFill({
      item: {
        strategyId: "unknown-strategy",
        purpose: "RECOVERY_BUY",
        symbol: "BTCUSDT",
      },
      fill: {},
      sequence: 1,
      market: {},
      state: {},
    }),
  )
})
