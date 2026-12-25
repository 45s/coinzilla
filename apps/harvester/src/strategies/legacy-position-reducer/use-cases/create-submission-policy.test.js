import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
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

function createShutdownContext({ side, shutdownRecoverySubmission = false } = {}) {
  return {
    dependencies: {
      state: {
        shutdownBuyGate: true,
      },
    },
    order: { side },
    symbol: "ZROUSDT",
    shutdownRecoverySubmission,
  }
}

test("LPR STOP blocks new BUY spending while allowing the recovery SELL", () => {
  const policy = createLegacyPositionReducerSubmissionPolicy()
  const buyBlocker = policy.getStopAdmissionBlocker(createContext({ side: "BUY" }))
  const sellBlocker = policy.getStopAdmissionBlocker(createContext({ side: "SELL" }))

  assert.equal(buyBlocker.reason, "LPR_STOP_BUY_GATE_ACTIVE")
  assert.equal(buyBlocker.explanation, "REASON: LPR BUY skipped because the durable STOP BUY-admission gate is active; new quote spending is blocked while eligible recovery SELL remains allowed.")
  assert.equal(buyBlocker.details.buyAdmissionBlocked, true)
  assert.equal(buyBlocker.details.sellAdmissionBlocked, false)
  assert.equal(sellBlocker, null)
})

test("LPR STOP fails closed while durable SELL admission is unverified", () => {
  const policy = createLegacyPositionReducerSubmissionPolicy()
  const blocker = policy.getStopAdmissionBlocker(createContext({
    side: "BUY",
    sellBlocked: null,
    buyBlocked: true,
  }))

  assert.equal(blocker.reason, "LPR_STOP_PERSISTENCE_UNVERIFIED")
  assert.equal(blocker.explanation, "REASON: LPR submission deferred because SELL admission is not explicitly confirmed as open; the STOP gate fails closed until the durable state is verified.")
  assert.equal(blocker.details.sellAdmissionBlocked, null)
  assert.equal(blocker.details.buyAdmissionBlocked, true)
})

test("LPR shutdown reports why BUY and non-recovery SELL submissions are blocked", () => {
  const policy = createLegacyPositionReducerSubmissionPolicy()
  const buyBlocker = policy.getShutdownSubmissionBlocker(
    createShutdownContext({ side: "BUY" }),
  )
  const sellBlocker = policy.getShutdownSubmissionBlocker(
    createShutdownContext({ side: "SELL" }),
  )
  const recoverySellBlocker = policy.getShutdownSubmissionBlocker(
    createShutdownContext({
      side: "SELL",
      shutdownRecoverySubmission: true,
    }),
  )

  assert.equal(buyBlocker.reason, "LPR_SHUTDOWN_BUY_GATE_ACTIVE")
  assert.equal(buyBlocker.explanation, "REASON: LPR BUY blocked because the shutdown BUY-admission gate is active.")
  assert.equal(sellBlocker.reason, "LPR_SHUTDOWN_RECOVERY_SELL_ONLY")
  assert.equal(sellBlocker.explanation, "REASON: LPR SELL blocked during shutdown because the submission is not an authorized recovery SELL.")
  assert.equal(recoverySellBlocker, null)
})
