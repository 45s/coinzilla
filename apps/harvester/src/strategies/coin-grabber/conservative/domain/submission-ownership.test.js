import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { ConservativeSubmissionOwnershipError, validateConservativeSubmissionOwnership } from "./submission-ownership.js"

test("accepts Conservative BUY and SELL purposes with Position ownership only", () => {
  for (const [purpose, side] of [["CONSERVATIVE_BUY", "BUY"], ["CONSERVATIVE_SELL", "SELL"], ["RECOVERY_SELL", "SELL"]]) {
    const ownership = validateConservativeSubmissionOwnership({
      order: { side },
      purpose,
      ownership: {
        strategyId: StrategyId.COIN_GRABBER,
        positionId: "position-1",
        purpose,
      },
    })
    assert.deepEqual(ownership, {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position-1",
      purpose,
    })
    assert.equal(Object.isFrozen(ownership), true)
  }
})

test("rejects non-Conservative ownership, LPR cycle identity, or mismatched order side", () => {
  assert.throws(() => validateConservativeSubmissionOwnership({
    order: { side: "SELL" },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position-1",
      purpose: "RECOVERY_SELL",
      cycleId: "cycle-1",
    },
  }), (error) => error instanceof ConservativeSubmissionOwnershipError &&
    error.name === "ConservativeSubmissionOwnershipError" &&
    error.code === "HARVESTER_CG_SUBMISSION_CYCLE_ID_FORBIDDEN")
  assert.throws(() => validateConservativeSubmissionOwnership({
    order: { side: "SELL" },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position-1",
      purpose: "RECOVERY_SELL",
    },
  }), (error) => error instanceof ConservativeSubmissionOwnershipError &&
    error.code === "HARVESTER_CG_SUBMISSION_STRATEGY_MISMATCH" &&
    error.context.receivedStrategyId === StrategyId.LEGACY_POSITION_REDUCER)
  assert.throws(() => validateConservativeSubmissionOwnership({
    order: { side: "BUY" },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position-1",
      purpose: "RECOVERY_SELL",
    },
  }), (error) => error instanceof ConservativeSubmissionOwnershipError &&
    error.code === "HARVESTER_CG_SUBMISSION_SIDE_MISMATCH" &&
    error.context.expectedSide === "SELL" && error.context.receivedSide === "BUY")
})
