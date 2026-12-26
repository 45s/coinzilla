import assert from "node:assert/strict"
import nodeTest from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createConservativeEnginePublicApi } from "./create-engine-public-api.js"

function createPublicApiContextFixture() {
  const ownedOrder = {
    clientOrderId: "cg-owned",
    market: {
      id: "binance:ADAUSDT",
      symbol: "ADAUSDT",
    },
  }
  const context = {
    processMarketPrice: () => "price",
    waitForFreshMarketPrice: () => "fresh-price",
    processBookTicker: () => "book",
    beginShutdown: () => "shutdown",
    waitForShutdownGate: () => "gate",
    auditShutdownSafety: () => "audit",
    getShutdownSafetySnapshot: () => "snapshot",
    processUserDataEvent: () => "user-data",
    reconcileOwnedOrders: () => "reconcile",
    reconcileRecoverySellsForShutdown: () => "recovery-sells",
    auditShutdownRecoverySellCoverage: () => "coverage",
    getLegacyPositionReducerShutdownSymbols: () => ["ADAUSDT"],
    auditLegacyPositionReducerShutdownSellCoverage: () => "lpr-coverage",
    cancelOwnedBuyOrdersForShutdown: () => "cancel",
    cancelOwnedBuyOrdersForSafetyHalt: () => "halt",
    stopAggressiveMarket: () => "stop",
    resumeAggressiveMarket: () => "resume",
    isAggressiveMarketStopped: () => false,
    processVolatilitySnapshot: () => "volatility",
    getOperatorMarketSnapshots: () => "markets",
    evaluateLatest: () => "evaluate",
    resumeDeferredEvaluations: () => "deferred",
    pauseMarket: () => "pause",
    resumeMarket: () => "unpause",
    pauseBuys: () => "pause-buys",
    resumeBuys: () => "resume-buys",
    state: {
      volatilityProtection: new Map([["ADAUSDT", { active: true }]]),
      registry: {
        orders: [ownedOrder],
        getActiveOrders: () => [ownedOrder],
        getOwnership: () => ({ strategyId: StrategyId.COIN_GRABBER }),
      },
      paused: new Set(["ADAUSDT"]),
      operatorPausedMarkets: new Set(["DOGEUSDT"]),
      replacementIntents: new Set(["ADAUSDT"]),
      trailingBuyRepriceIntents: new Set(["DOGEUSDT"]),
      deferredEvaluations: new Set(["LINKUSDT"]),
      operatorAllBuysPaused: true,
      operatorBuyPausedMarkets: new Set(["ZROUSDT"]),
      lastBuyPrices: new Map([["ADAUSDT", "0.5"]]),
    },
  }
  return {
    context,
    ownedOrder,
  }
}

nodeTest("returns a frozen public facade backed by live strategy state projections", () => {
  const { context, ownedOrder } = createPublicApiContextFixture()
  const api = createConservativeEnginePublicApi({ context })


  assert.equal(Object.isFrozen(api), true, "The public engine API must be immutable.")
  assert.equal(api.getOrders()[0], ownedOrder, "Order queries must expose the canonical registry order.")
  assert.deepEqual(api.getActiveOrders(), [ownedOrder], "Active-order queries must use Conservative ownership.")
  assert.deepEqual(api.getPausedMarkets(), ["ADAUSDT"], "Pause projections must reflect current state.")
  assert.deepEqual(api.getOperatorPausedMarkets(), ["DOGEUSDT"], "Operator pause projections must remain separate.")
  assert.deepEqual(api.getRecoveryIntents().deferredEvaluations, ["LINKUSDT"], "Recovery intent projections must be current.")
  assert.equal(api.getVolatilityProtectionState({ symbol: "ADAUSDT" }).active, true, "Volatility state must be read from the live map.")
  assert.equal(api.getLastBuyPrice({ symbol: "ADAUSDT" }), "0.5", "The last BUY price must remain available through the facade.")
  assert.deepEqual(api.getLegacyPositionReducerShutdownSymbols(), ["ADAUSDT"], "The LPR participant must receive configured market identities.")
  assert.equal(api.auditLegacyPositionReducerShutdownSellCoverage({ symbols: ["ADAUSDT"] }), "lpr-coverage", "The LPR coverage audit must be exposed through the composed engine facade.")
})

nodeTest("rejects an incomplete runtime context instead of exposing a partial public facade", () => {
  assert.throws(
    () => createConservativeEnginePublicApi({ context: undefined }),
    TypeError,
    "A Conservative public facade must not be exposed without its composed runtime context.",
  )
})
