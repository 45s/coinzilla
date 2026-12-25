import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { validateLegacyPositionReducerSubmissionOwnership } from "./submission-ownership.js"

test("accepts LPR BUY and SELL purposes with Position and cycle identity", () => {
  for (const [purpose, side] of [["RECOVERY_BUY", "BUY"], ["RECOVERY_SELL", "SELL"]]) {
    const ownership = validateLegacyPositionReducerSubmissionOwnership({
      order: { side },
      purpose,
      ownership: {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: "position-1",
        cycleId: "cycle-1",
        purpose,
      },
    })
    assert.deepEqual(ownership, {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position-1",
      purpose,
      cycleId: "cycle-1",
    })
    assert.equal(Object.isFrozen(ownership), true)
  }
})

test("rejects cross-strategy LPR ownership, missing cycle identity, or mismatched side", () => {
  assert.throws(() => validateLegacyPositionReducerSubmissionOwnership({
    order: { side: "SELL" },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position-1",
      purpose: "RECOVERY_SELL",
    },
  }), /cycleId/)
  assert.throws(() => validateLegacyPositionReducerSubmissionOwnership({
    order: { side: "BUY" },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position-1",
      cycleId: "cycle-1",
      purpose: "RECOVERY_SELL",
    },
  }), /order side/)
  assert.throws(() => validateLegacyPositionReducerSubmissionOwnership({
    order: { side: "SELL" },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position-1",
      cycleId: "cycle-1",
      purpose: "RECOVERY_SELL",
    },
  }), /strategyId must be legacy-position-reducer/)
})
