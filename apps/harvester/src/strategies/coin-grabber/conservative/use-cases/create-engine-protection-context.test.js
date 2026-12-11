import assert from "node:assert/strict"
import test from "node:test"
import { createConservativeEngineProtectionContext } from "./create-engine-protection-context.js"

test("composes Conservative volatility and operator controls on the injected transition queue", async () => {
  const runTransition = ({ task }) => task()
  const context = {
    dependencies: { isStopping: () => true, logger: {} },
    state: { operatorPausedMarkets: new Set() },
    pairs: { ADAUSDT: { enabled: true } },
    runTransition,
    isVolatilityProtectionEnabledForSymbol: () => true,
    cancelOwnedBuyOrders: async () => ({ ok: true, data: { canceled: 0, reconciled: 0 } }),
    evaluateLatestTransition: async () => ({ ok: true }),
    hasPendingRecoveryManagedCancellation: () => false,
    volatilityProtectionEnabled: true,
  }
  createConservativeEngineProtectionContext({ context })
  assert.equal(typeof context.processVolatilitySnapshot, "function")
  assert.equal(typeof context.pauseMarket, "function")
  const paused = await context.pauseMarket({ symbol: "ADAUSDT" })
  assert.equal(paused.ok, true)
  assert.equal(context.state.operatorPausedMarkets.has("ADAUSDT"), true)
  const skipped = await context.processVolatilitySnapshot({ symbol: "ADAUSDT" })
  assert.equal(skipped.ok, true)
  assert.equal(skipped.data.reason, "STOPPING")
})
