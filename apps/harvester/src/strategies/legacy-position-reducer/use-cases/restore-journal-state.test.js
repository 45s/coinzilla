import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  assertLegacyPositionReducerJournalReplayDeferred,
  createLegacyPositionReducerOrderOwnership,
  replayLegacyPositionReducerFill,
} from "./restore-journal-state.js"

function createReplayableBuyEvidence() {
  const item = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    purpose: "RECOVERY_BUY",
    side: "BUY",
    positionId: "position-1",
    cycleId: "cycle-1",
    clientOrderId: "buy-1",
    brokerOrderId: "broker-1",
    symbol: "ADAUSDT",
    submissionOutcome: "ACKNOWLEDGED",
    exchangeStatusHint: "FILLED",
    cancellationState: "NONE",
    fillIds: ["fill-1"],
    cumulativeFillQuantity: "1.25",
    quantity: "1.25",
  }
  const fill = {
    fillId: "fill-1",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    purpose: "RECOVERY_BUY",
    side: "BUY",
    clientOrderId: "buy-1",
    brokerOrderId: "broker-1",
    symbol: "ADAUSDT",
    positionId: "position-1",
    cycleId: "cycle-1",
  }
  return {
    item,
    fill,
  }
}

function createIdempotentPortfolio() {
  const appliedFillIds = new Set()
  const portfolio = {
    applyFill: ({ fill }) => {
      const applied = !appliedFillIds.has(fill.id)
      appliedFillIds.add(fill.id)
      return {
        portfolio,
        applied,
      }
    },
  }
  return portfolio
}

test("defers journal replay when LPR SELL activity lacks mixed-allocation evidence", () => {
  assert.throws(
    () => assertLegacyPositionReducerJournalReplayDeferred({
      data: {
        orders: [{
          strategyId: StrategyId.LEGACY_POSITION_REDUCER,
          purpose: "RECOVERY_SELL",
          side: "SELL",
          clientOrderId: "sell-1",
        }],
        fills: [],
      },
    }),
    /Journal replay is deferred/,
    "An LPR SELL must not be reconstructed without durable mixed-sell allocation evidence.",
  )
})

test("replays a fully evidenced LPR BUY fill through the idempotent account Portfolio boundary", () => {
  const { item, fill } = createReplayableBuyEvidence()
  assert.doesNotThrow(
    () => assertLegacyPositionReducerJournalReplayDeferred({
      data: {
        orders: [item],
        fills: [fill],
      },
    }),
    "A fully acknowledged and exactly matched LPR BUY fill is the supported replay path.",
  )
  const state = {
    portfolio: createIdempotentPortfolio(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
  }
  const executionFill = {
    ...fill,
    id: "fill-1",
    quantity: {
      amount: "1.25",
    },
    quoteQuantity: {
      amount: "2.5",
    },
  }
  replayLegacyPositionReducerFill({
    item,
    fill: executionFill,
    state,
  })
  replayLegacyPositionReducerFill({
    item,
    fill: executionFill,
    state,
  })
  const execution = state.legacyPositionReducerBuyExecutionByCycle.get("cycle-1")
  assert.equal(execution.quantity, "1.25", "Duplicate replay must not double-count the LPR cycle's BUY quantity.")
  assert.equal(execution.fillIds.size, 1, "The LPR cycle replay ledger must retain one canonical fill identity.")
})

test("creates canonical LPR order ownership and ignores orders owned by another strategy", () => {
  const ownership = createLegacyPositionReducerOrderOwnership({
    order: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position-1",
      purpose: "RECOVERY_BUY",
      cycleId: "cycle-1",
      clientOrderId: "buy-1",
      brokerOrderId: "broker-1",
    },
  })
  assert.equal(ownership.strategyId, StrategyId.LEGACY_POSITION_REDUCER, "Recovered order ownership must use the canonical LPR identity.")
  assert.equal(ownership.positionId, "position-1", "Recovered order ownership must preserve its Position identity.")
  assert.equal(
    createLegacyPositionReducerOrderOwnership({
      order: { strategyId: StrategyId.COIN_GRABBER },
    }),
    undefined,
    "The LPR replay adapter must not claim Coin Grabber orders.",
  )
})
