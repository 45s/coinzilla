import test from "node:test"
import assert from "node:assert/strict"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { validateGridSubmissionOwnership } from "./submission-ownership.js"

test("Grid submission ownership accepts matching settings id, purpose, and side", () => {
  const ownership = validateGridSubmissionOwnership({
    order: {
      side: "BUY",
      type: "LIMIT",
    },
    purpose: "GRID_BUY",
    ownership: {
      strategyId: StrategyId.GRID,
      positionId: "grid-settings-1",
      purpose: "GRID_BUY",
    },
  })
  assert.deepEqual(ownership, {
    strategyId: StrategyId.GRID,
    positionId: "grid-settings-1",
    purpose: "GRID_BUY",
  })
})

test("Grid submission ownership rejects a purpose/side mismatch", () => {
  assert.throws(() => validateGridSubmissionOwnership({
    order: {
      side: "SELL",
      type: "LIMIT",
    },
    purpose: "GRID_BUY",
    ownership: {
      strategyId: StrategyId.GRID,
      positionId: "grid-settings-1",
      purpose: "GRID_BUY",
    },
  }), { code: "HARVESTER_GRID_SUBMISSION_PURPOSE_MISMATCH" })
})

test("Grid submission ownership rejects another strategy identity", () => {
  assert.throws(() => validateGridSubmissionOwnership({
    order: {
      side: "BUY",
      type: "LIMIT",
    },
    purpose: "GRID_BUY",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "grid-settings-1",
      purpose: "GRID_BUY",
    },
  }), { code: "HARVESTER_GRID_SUBMISSION_STRATEGY_MISMATCH" })
})


test("Grid submission ownership rejects non-limit order types", () => {
  assert.throws(() => validateGridSubmissionOwnership({
    order: {
      side: "BUY",
      type: "MARKET",
    },
    purpose: "GRID_BUY",
    ownership: {
      strategyId: StrategyId.GRID,
      positionId: "grid-settings-1",
      purpose: "GRID_BUY",
    },
  }), { code: "HARVESTER_GRID_ORDER_TYPE_INVALID" })
})
