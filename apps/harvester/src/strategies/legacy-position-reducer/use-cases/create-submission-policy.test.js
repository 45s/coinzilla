import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createLegacyPositionReducerSubmissionPolicy } from "./create-submission-policy.js"

function createContext({ side, sellBlocked = false, buyBlocked = true } = {}) {
  return {
    dependencies: {
      isLegacyPositionReducerSellAdmissionBlocked: () => sellBlocked,
      isLegacyPositionReducerBuyAdmissionBlocked: () => buyBlocked,
    },
    order: { side },
    purpose: side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL",
    ownership: { strategyId: StrategyId.LEGACY_POSITION_REDUCER },
    symbol: "ZROUSDT",
  }
}

test("LPR STOP blocks new BUY spending while allowing the recovery SELL", () => {
  const policy = createLegacyPositionReducerSubmissionPolicy()
  const buyBlocker = policy.getStopAdmissionBlocker(createContext({ side: "BUY" }))
  const sellBlocker = policy.getStopAdmissionBlocker(createContext({ side: "SELL" }))

  assert.equal(buyBlocker.reason, "RECOVERY_SELLER_STOP_BUY_GATE_ACTIVE")
  assert.equal(sellBlocker, null)
})

test("LPR STOP fails closed when SELL persistence is unverified", () => {
  const policy = createLegacyPositionReducerSubmissionPolicy()
  const blocker = policy.getStopAdmissionBlocker(createContext({
    side: "BUY",
    sellBlocked: undefined,
    buyBlocked: true,
  }))

  assert.equal(blocker.reason, "RECOVERY_SELLER_STOP_PERSISTENCE_UNVERIFIED")
})
