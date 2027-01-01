import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { resolveAggressiveJournalStrategyId } from "./resolve-journal-strategy.js"

test("resolves Aggressive identity from its grid purpose or legacy mode", () => {
  assert.equal(
    resolveAggressiveJournalStrategyId({ item: { purpose: "GRID_BUY" } }),
    StrategyId.COIN_GRABBER_AGGRESSIVE,
    "A persisted grid BUY purpose must be attributed to the Aggressive strategy.",
  )
  assert.equal(
    resolveAggressiveJournalStrategyId({ item: {},
strategyMode: "aggressive" }),
    StrategyId.COIN_GRABBER_AGGRESSIVE,
    "An Aggressive legacy process mode must be resolved by the Aggressive context.",
  )
})

test("does not claim another strategy's explicit identity", () => {
  assert.equal(
    resolveAggressiveJournalStrategyId({ item: { strategyId: StrategyId.COIN_GRABBER } }),
    undefined,
    "The Aggressive resolver must not claim a Conservative-owned Journal event.",
  )
})
