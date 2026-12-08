import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createMarketEventOperations, getUserDataEventSymbol } from "./create-conservative-market-event-operations.js"

nodeTest("resolves the market symbol from canonical order and fill event records", () => {
  assert.equal(
    getUserDataEventSymbol({
      executedOrder: {
        market: {
          symbol: "ADAUSDT",
        },
      },
      order: {
        market: {
          symbol: "DOGEUSDT",
        },
      },
      symbol: "LINKUSDT",
    }),
    "ADAUSDT",
    "The canonical executed order market must take precedence over secondary event fields.",
  )
  assert.equal(
    getUserDataEventSymbol({
      fill: {
        market: {
          symbol: "ZROUSDT",
        },
      },
    }),
    "ZROUSDT",
    "A fill market must identify the affected strategy market.",
  )
})

nodeTest("invalidates shutdown safety before processing late user-data evidence", async () => {
  const calls = []
  const context = {
    state: {
      shutdownBuyGate: true,
    },
    runTransition: async ({ task }) => task(),
    invalidateShutdownSafety: (input) => calls.push(["invalidate", input]),
    processUserDataEventTransition: async (input) => {
      calls.push(["process", input])
      return {
        ok: true,
        data: {
          processed: true,
        },
      }
    },
  }
  createMarketEventOperations({ context })
  const result = await context.processUserDataEvent({
    event: {
      order: {
        market: {
          symbol: "ADAUSDT",
        },
      },
    },
  })
  assert.equal(result.ok, true, "The event must continue through the existing serialized transition.")
  assert.deepEqual(calls, [
    ["invalidate", {
      symbol: "ADAUSDT",
      reason: "LATE_ORDER_EXECUTION_EVIDENCE",
    }],
    ["process", {
      event: {
        order: {
          market: {
            symbol: "ADAUSDT",
          },
        },
      },
      recoveryMode: false,
    }],
  ], "Shutdown proof must be invalidated before the late execution event is applied.")
})

nodeTest("does not refresh volatility protection after the shutdown BUY gate is latched", async () => {
  const calls = []
  const context = {
    state: {
      shutdownBuyGate: true,
    },
    refreshVolatilityProtectionIfNeeded: async () => {
      calls.push("refresh")
      return {
        ok: true,
      }
    },
    runTransition: async ({ task }) => task(),
    processMarketPriceTransition: async (input) => {
      calls.push(input)
      return {
        ok: true,
      }
    },
  }
  createMarketEventOperations({ context })
  const result = await context.processMarketPrice({
    symbol: "ADAUSDT",
    priceEvent: {
      price: "0.5",
    },
  })
  assert.equal(result.ok, true, "The latched shutdown path must still process the serialized market event.")
  assert.deepEqual(calls, [{
    symbol: "ADAUSDT",
    priceEvent: {
      price: "0.5",
    },
  }], "The shutdown gate must bypass volatility refresh and preserve market processing.")
})
