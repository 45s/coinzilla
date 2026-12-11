import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { validateConservativeSubmissionOwnership } from "./submission-ownership.js"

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

test("rejects Conservative ownership with LPR cycle identity or mismatched order side", () => {
  assert.throws(() => validateConservativeSubmissionOwnership({
    order: { side: "SELL" },
    purpose: "RECOVERY_SELL",
    ownership: {
      positionId: "position-1",
      purpose: "RECOVERY_SELL",
      cycleId: "cycle-1",
    },
  }), /cycleId/)
  assert.throws(() => validateConservativeSubmissionOwnership({
    order: { side: "BUY" },
    purpose: "RECOVERY_SELL",
    ownership: {
      positionId: "position-1",
      purpose: "RECOVERY_SELL",
    },
  }), /order side/)
})
