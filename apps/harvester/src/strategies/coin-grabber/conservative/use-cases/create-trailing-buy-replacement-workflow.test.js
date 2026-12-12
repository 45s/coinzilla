import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createConservativeTrailingBuyReplacementWorkflow } from "./create-trailing-buy-replacement-workflow.js"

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
