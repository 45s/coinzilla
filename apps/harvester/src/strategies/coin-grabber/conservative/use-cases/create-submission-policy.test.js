import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createConservativeSubmissionPolicy } from "./create-submission-policy.js"

test("Conservative submission policy reserves one recovery SELL per owned Position", () => {
  const policy = createConservativeSubmissionPolicy()
  const blocker = policy.getStateBlocker({
    symbol: "DOGEUSDT",
    order: {
      side: "SELL",
      clientOrderId: "new-recovery-sell",
      market: { id: "doge-market" },
    },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "doge-position",
    },
    state: {
      registry: {
        getActiveOrders: () => [{
          side: "SELL",
          clientOrderId: "existing-recovery-sell",
          brokerOrderId: "broker-existing",
          status: "OPEN",
          market: { id: "doge-market" },
        }],
        getOwnership: () => ({
          strategyId: StrategyId.COIN_GRABBER,
          positionId: "doge-position",
        }),
      },
    },
  })

  assert.equal(blocker.reason, "RECOVERY_SELL_ALREADY_ACTIVE")
  assert.equal(blocker.details.existingClientOrderId, "existing-recovery-sell")
})

test("Conservative recovery SELL exemption is limited to an owned SELL purpose", () => {
  const policy = createConservativeSubmissionPolicy()

  assert.equal(policy.isRecoverySell({
    order: { side: "SELL" },
    purpose: "RECOVERY_SELL",
  }), true)
  assert.equal(policy.isRecoverySell({
    order: { side: "BUY" },
    purpose: "RECOVERY_SELL",
  }), false)
  assert.equal(policy.isRecoverySell({
    order: { side: "SELL" },
    purpose: "STANDING_SELL",
  }), false)
})
