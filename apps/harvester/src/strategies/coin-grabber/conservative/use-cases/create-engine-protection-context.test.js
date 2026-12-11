import assert from "node:assert/strict"
import test from "node:test"
import { createConservativeEngineProtectionContext } from "./create-engine-protection-context.js"

function createContext() {
  return {
    dependencies: {
      isStopping: () => false,
      isVolatilityProtectionEnabledForSymbol: () => false,
      getVolatilityData: async () => undefined,
      logger: {},
    },
    state: {
      volatilityProtection: new Map(),
      paused: new Set(),
      durablePausedMarkets: new Set(),
      recoveryManagedPausedMarkets: new Set(),
      replacementIntents: new Map(),
      trailingBuyRepriceIntents: new Map(),
      operatorPausedMarkets: new Set(),
    },
    pairs: { ADAUSDT: { enabled: true } },
    isVolatilityProtectionEnabledForSymbol: () => false,
    runTransition: async ({ task }) => task(),
    cancelOwnedBuyOrders: async () => ({ ok: true }),
    evaluateLatestTransition: async () => ({ ok: true }),
    volatilityProtectionEnabled: false,
    hasPendingRecoveryManagedCancellation: () => false,
  }
}

test("composes volatility and operator controls into the Conservative runtime context", () => {
  const context = createContext()
  createConservativeEngineProtectionContext({ context })

  assert.equal(typeof context.processVolatilitySnapshot, "function")
  assert.equal(typeof context.refreshVolatilityProtectionIfNeeded, "function")
  assert.equal(typeof context.pauseMarket, "function")
  assert.equal(typeof context.resumeMarket, "function")
  assert.equal(typeof context.pauseBuys, "function")
  assert.equal(typeof context.resumeBuys, "function")
})

test("rejects a missing runtime context rather than composing partial protection controls", () => {
  assert.throws(
    () => createConservativeEngineProtectionContext({}),
    TypeError,
  )
})
