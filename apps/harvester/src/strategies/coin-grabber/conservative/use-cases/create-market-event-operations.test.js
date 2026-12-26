import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createMarketEventOperations, getUserDataEventSymbol } from "./create-market-event-operations.js"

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

nodeTest("resolves fallback symbol fields and tolerates symbol-less events", () => {
  assert.equal(getUserDataEventSymbol({
    order: {
      market: {
        symbol: "DOGEUSDT",
      },
    },
    market: {
      symbol: "ADAUSDT",
    },
    symbol: "LINKUSDT",
    s: "ZROUSDT",
  }), "DOGEUSDT")
  assert.equal(getUserDataEventSymbol({
    market: {
      symbol: "ADAUSDT",
    },
    symbol: "LINKUSDT",
  }), "ADAUSDT")
  assert.equal(getUserDataEventSymbol({
    symbol: "LINKUSDT",
    s: "ZROUSDT",
  }), "LINKUSDT")
  assert.equal(
    getUserDataEventSymbol({
      symbol: null,
      s: "ZROUSDT",
    }),
    "ZROUSDT",
  )
  assert.equal(getUserDataEventSymbol({ s: "ZROUSDT" }), "ZROUSDT")
  assert.equal(getUserDataEventSymbol({}), undefined)
  assert.equal(getUserDataEventSymbol(null), undefined)
})

// Cover normal, failed-refresh, shutdown-latched and symbol-less event paths explicitly.
function createMarketEventProtectionFixture() {
  const calls = []
  let protectionResult = { ok: true }
  const context = {
    state: {
      shutdownBuyGate: false,
    },
    refreshVolatilityProtectionIfNeeded: async ({ symbol }) => {
      calls.push(["refresh", symbol])
      return protectionResult
    },
    runTransition: async ({ task }) => task(),
    processMarketPriceTransition: async (input) => {
      calls.push(["price", input])
      return { ok: true }
    },
    processMarketBookTransition: async (input) => {
      calls.push(["book", input])
      return { ok: true }
    },
  }
  createMarketEventOperations({ context })
  return {
    calls,
    context,
    setProtectionResult: (result) => {
      protectionResult = result
    },
  }
}

nodeTest("refreshes volatility protection before ordinary market events and stops on refresh failure", async () => {
  const fixture = createMarketEventProtectionFixture()
  const { calls, context } = fixture

  const priceResult = await context.processMarketPrice({
    symbol: "ADAUSDT",
    priceEvent: { price: "0.5" },
  })
  const bookResult = await context.processBookTicker({
    symbol: "ADAUSDT",
    bookTicker: {
      bidPrice: "0.49",
      askPrice: "0.51",
    },
  })
  assert.equal(priceResult.ok, true)
  assert.equal(bookResult.ok, true)
  assert.deepEqual(calls.map(([kind]) => kind), ["refresh", "price", "refresh", "book"])

  const protectionFailure = {
    ok: false,
    errors: [new Error("volatility refresh unavailable")],
  }
  fixture.setProtectionResult(protectionFailure)
  const blockedPrice = await context.processMarketPrice({
    symbol: "DOGEUSDT",
    priceEvent: { price: "0.1" },
  })
  const blockedBook = await context.processBookTicker({
    symbol: "DOGEUSDT",
    bookTicker: {
      bidPrice: "0.09",
      askPrice: "0.11",
    },
  })
  assert.equal(blockedPrice, protectionFailure)
  assert.equal(blockedBook, protectionFailure)
  assert.deepEqual(calls.map(([kind]) => kind), [
    "refresh",
    "price",
    "refresh",
    "book",
    "refresh",
    "refresh",
  ])
})

nodeTest("invalidates symbol-less late evidence and skips invalidation outside shutdown", async () => {
  const calls = []
  const event = {}
  const context = {
    state: {
      shutdownBuyGate: true,
    },
    runTransition: async ({ task }) => task(),
    invalidateShutdownSafety: (input) => calls.push(["invalidate", input]),
    processUserDataEventTransition: async (input) => {
      calls.push(["process", input])
      return { ok: true }
    },
  }
  createMarketEventOperations({ context })

  await context.processUserDataEvent({
    event,
    recoveryMode: true,
  })
  context.state.shutdownBuyGate = false
  await context.processUserDataEvent({ event })

  assert.deepEqual(calls, [
    ["invalidate", {
      reason: "LATE_ORDER_EXECUTION_EVIDENCE",
    }],
    ["process", {
      event,
      recoveryMode: true,
    }],
    ["process", {
      event,
      recoveryMode: false,
    }],
  ])
})
