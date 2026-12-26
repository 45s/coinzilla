import assert from "node:assert/strict"
import nodeTest from "node:test"
import { getEvaluationGateResult } from "./get-strategy-evaluation-gate.js"

function createGateDependencies(overrides = {}) {
  return {
    hasBlockingOpenOrdersForSymbol: () => false,
    isStopping: () => false,
    canTrade: () => true,
    isMarketPriceFresh: () => true,
    ...overrides,
    state: {
      shutdownBuyGate: false,
      paused: new Set(),
      deferredEvaluations: new Set(),
      prices: new Map([["ADAUSDT", { price: "0.5" }]]),
      ...overrides.state,
    },
  }
}

nodeTest("closes ordinary evaluation while the shutdown BUY gate is latched", () => {
  const result = getEvaluationGateResult({
    dependencies: createGateDependencies({
      state: {
        shutdownBuyGate: true,
      },
    }),
    symbol: "ADAUSDT",
  })

  assert.equal(result.data.skipped, true, "A latched shutdown BUY gate must skip ordinary evaluation")
  assert.equal(result.data.reason, "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE", "The skip must expose the shutdown gate reason")
})

nodeTest("allows only managed shutdown recovery through its own pause", () => {
  const dependencies = createGateDependencies({
    state: {
      paused: new Set(["ADAUSDT"]),
      recoveryManagedPausedMarkets: new Set(["ADAUSDT"]),
      recoveryManagedCancellationClientOrderIds: new Set(),
    },
    isStopping: () => true,
    canTrade: () => false,
  })

  const result = getEvaluationGateResult({
    dependencies,
    symbol: "ADAUSDT",
    shutdownRecoveryOnly: true,
  })

  assert.equal(result.marketPrice.price, "0.5", "Managed shutdown recovery must retain the fresh market price")
})

nodeTest("defers evaluation when an unowned open order blocks the market", () => {
  const dependencies = createGateDependencies({
    hasBlockingOpenOrdersForSymbol: () => true,
  })

  const result = getEvaluationGateResult({
    dependencies,
    symbol: "ADAUSDT",
  })

  assert.equal(result.data.reason, "UNOWNED_OPEN_ORDER", "The gate must identify the blocking order class")
  assert.equal(dependencies.state.deferredEvaluations.has("ADAUSDT"), true, "The blocked market must be deferred")
})
