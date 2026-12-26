import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createConservativeTrailingBuyReplacementWorkflow } from "./create-trailing-buy-replacement-workflow.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

nodeTest("does not replace a trailing BUY after the shutdown BUY gate is latched", async () => {
  const calls = []
  const handler = createConservativeTrailingBuyReplacementWorkflow({
    context: {
      state: {
        shutdownBuyGate: true,
      },
    },
    dependencies: {},
  })

  const result = await handler({
    symbol: "ADAUSDT",
    marketPrice: {
      price: "0.5",
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.skipped, true)
  assert.equal(result.data.reason, "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE")
  assert.deepEqual(calls, [])
})

nodeTest("routes evaluation through the existing transition when the operator BUY gate is paused", async () => {
  const calls = []
  const handler = createConservativeTrailingBuyReplacementWorkflow({
    context: {
      state: {
        shutdownBuyGate: false,
        operatorAllBuysPaused: true,
      },
      evaluateLatestTransition: async (input) => {
        calls.push(input)
        return {
          ok: true,
          data: {
            evaluated: true,
          },
        }
      },
    },
    dependencies: {},
  })

  const result = await handler({
    symbol: "ADAUSDT",
    marketPrice: {
      price: "0.5",
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.evaluated, true)
  assert.deepEqual(calls, [{
    symbol: "ADAUSDT",
  }])
})

nodeTest("continues ordinary evaluation when no owned trailing BUY is active", async () => {
  const calls = []
  const handler = createConservativeTrailingBuyReplacementWorkflow({
    context: {
      state: {
        shutdownBuyGate: false,
        operatorAllBuysPaused: false,
        trailingBuy: new Map(),
        registry: {
          getActiveOrders: () => [],
          getOwnership: () => undefined,
        },
      },
      getCurrentMarketMetadata: () => ({
        market: {
          id: "ada-usdt",
        },
      }),
      pairs: {
        ADAUSDT: {
          enabled: true,
        },
      },
      evaluateLatestTransition: async (input) => {
        calls.push(input)
        return {
          ok: true,
          data: {
            evaluated: true,
          },
        }
      },
    },
    dependencies: {},
  })

  const result = await handler({
    symbol: "ADAUSDT",
    marketPrice: {
      price: "0.5",
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.evaluated, true)
  assert.deepEqual(calls, [{
    symbol: "ADAUSDT",
  }])
})



function createActiveTrailingBuyOrder() {
  return {
    clientOrderId: "trailing-buy-1",
    brokerOrderId: "broker-trailing-buy-1",
    side: "BUY",
    market: {
      id: "binance:spot:ADAUSDT",
      symbol: "ADAUSDT",
    },
    value: {
      clientOrderId: "trailing-buy-1",
    },
  }
}

function createActiveTrailingBuyState(activeBuy) {
  return {
    shutdownBuyGate: false,
    operatorAllBuysPaused: false,
    trailingBuy: new Map([["ADAUSDT", true]]),
    registry: {
      getActiveOrders: () => [activeBuy],
      getOwnership: () => ({
        strategyId: StrategyId.COIN_GRABBER,
        purpose: "TRAILING_BUY",
      }),
    },
    lastAdjustmentPrices: new Map(),
    lastBuyPrices: new Map(),
    buyReferenceOverrides: new Map(),
    marketPriceEventIds: new Map(),
  }
}


function createActiveTrailingBuyContext({ canTrade = true, stopping = false } = {}) {
  const activeBuy = createActiveTrailingBuyOrder()
  const state = createActiveTrailingBuyState(activeBuy)
  const calls = []
  const context = {
    state,
    pairs: {
      ADAUSDT: {
        enabled: true,
        priceStepPercent: "1",
      },
    },
    getCurrentMarketMetadata: () => ({
      market: {
        id: "binance:spot:ADAUSDT",
      },
    }),
    evaluateLatestTransition: async (input) => {
      calls.push(["evaluate", input])
      return {
        ok: true,
        data: {
          preflightValid: true,
          submittedOrders: [],
        },
      }
    },
    cancelAndReconcileTrailingBuy: async (input) => {
      calls.push(["cancel", input])
      return {
        ok: true,
      }
    },
  }
  const dependencies = {
    getPortfolio: () => ({
      getPosition: () => undefined,
    }),
    strategyPolicy: {
      evaluateTrailingBuyRepricing: () => ({
        shouldReplace: true,
        adjustmentThreshold: "1",
      }),
    },
    canTrade: () => canTrade,
    isStopping: () => stopping,
  }
  return {
    calls,
    state,
    activeBuy,
    context,
    dependencies,
  }
}

nodeTest("does not submit a replacement when cancellation succeeds but trading readiness is closed", async () => {
  const fixture = createActiveTrailingBuyContext({ canTrade: false })
  const handler = createConservativeTrailingBuyReplacementWorkflow({
    context: fixture.context,
    dependencies: fixture.dependencies,
  })
  const result = await handler({
    symbol: "ADAUSDT",
    marketPrice: {
      price: "0.5",
    },
  })
  assert.equal(result.ok, true, "A safely canceled trailing BUY may wait for trading readiness.")
  assert.equal(result.data.waitingForTradingReadiness, true)
  assert.equal(fixture.calls.filter(([name]) => name === "cancel").length, 1)
  assert.equal(fixture.calls.filter(([name]) => name === "evaluate").length, 1,
    "No new BUY evaluation may follow cancellation while readiness is closed.")
})

nodeTest("does not submit a replacement while the runtime is stopping", async () => {
  const fixture = createActiveTrailingBuyContext({ stopping: true })
  const handler = createConservativeTrailingBuyReplacementWorkflow({
    context: fixture.context,
    dependencies: fixture.dependencies,
  })
  const result = await handler({
    symbol: "ADAUSDT",
    marketPrice: {
      price: "0.5",
    },
  })
  assert.equal(result.ok, true, "The stopping state must skip trailing BUY replacement.")
  assert.equal(result.data.reason, "STOPPING")
  assert.equal(fixture.calls.length, 0, "A stopping runtime must skip evaluation before canceling or replacing a trailing BUY.")
})
