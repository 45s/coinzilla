import assert from "node:assert/strict"
import test from "node:test"
import { resolveDynamicOrderPriceBounds } from "./order-price-bounds.js"

const exchangeInfo = (filters) => ({
  symbols: [{
    symbol: "ADAUSDT",
    filters,
  }],
})

test("uses a current reference price for side-specific SELL bounds", async () => {
  const calls = []
  const result = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PERCENT_PRICE_BY_SIDE",
      bidMultiplierUp: "1.2",
      bidMultiplierDown: "0.8",
      askMultiplierUp: "1.1",
      askMultiplierDown: "0.9",
      avgPriceMins: 5,
    }]),
    request: async ({ method, params }) => {
      calls.push({
        method,
        params,
      })
      return {
        data: {
          symbol: "ADAUSDT",
          referencePrice: "10",
          timestamp: 100,
        },
      }
    },
  })

  assert.deepEqual(result, {
    status: "SUPPORTED",
    side: "SELL",
    minPrice: "9",
    maxPrice: "11",
    observedAt: 100,
    source: "REFERENCE_PRICE",
  })
  assert.deepEqual(calls, [{
    method: "referencePrice",
    params: { symbol: "ADAUSDT" },
  }])
})

test("falls back to the exact required average-price window when no reference price exists", async () => {
  const calls = []
  const result = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PERCENT_PRICE",
      multiplierUp: "1.2",
      multiplierDown: "0.8",
      avgPriceMins: 5,
    }]),
    request: async ({ method }) => {
      calls.push(method)
      if (method === "referencePrice") {
        const error = new Error("No reference price")
        error.code = -2043
        throw error
      }
      return {
        data: {
          symbol: "ADAUSDT",
          mins: 5,
          price: "10",
          closeTime: 200,
        },
      }
    },
  })

  assert.deepEqual(result, {
    status: "SUPPORTED",
    side: "SELL",
    minPrice: "8",
    maxPrice: "12",
    observedAt: 200,
    source: "AVERAGE_PRICE",
  })
  assert.deepEqual(calls, ["referencePrice", "avgPrice"])
})

test("uses last traded price only when the active constraint explicitly specifies a zero-minute window", async () => {
  const calls = []
  const result = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PERCENT_PRICE",
      multiplierUp: "1.1",
      multiplierDown: "0.9",
      avgPriceMins: 0,
    }]),
    request: async ({ method }) => {
      calls.push(method)
      if (method === "referencePrice") {
        const error = new Error("No reference price")
        error.code = -2043
        throw error
      }
      return {
        data: {
          symbol: "ADAUSDT",
          price: "10",
        },
      }
    },
    now: () => 300,
  })

  assert.deepEqual(result, {
    status: "SUPPORTED",
    side: "SELL",
    minPrice: "9",
    maxPrice: "11",
    observedAt: 300,
    source: "LAST_PRICE",
  })
  assert.deepEqual(calls, ["referencePrice", "ticker.price"])
})

test("intersects all applicable dynamic constraints", async () => {
  const result = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([
      {
        filterType: "PERCENT_PRICE",
        multiplierUp: "1.2",
        multiplierDown: "0.8",
        avgPriceMins: 5,
      },
      {
        filterType: "PERCENT_PRICE_BY_SIDE",
        bidMultiplierUp: "1.2",
        bidMultiplierDown: "0.8",
        askMultiplierUp: "1.1",
        askMultiplierDown: "0.9",
        avgPriceMins: 5,
      },
    ]),
    request: async () => ({
      data: {
        symbol: "ADAUSDT",
        referencePrice: "10",
        timestamp: 100,
      },
    }),
  })

  assert.equal(result.minPrice, "9")
  assert.equal(result.maxPrice, "11")
})

test("returns NOT_APPLICABLE when no dynamic price constraint exists", async () => {
  let requested = false
  const result = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PRICE_FILTER",
      tickSize: "0.01",
    }]),
    request: async () => {
      requested = true
    },
  })

  assert.deepEqual(result, {
    status: "NOT_APPLICABLE",
  })
  assert.equal(requested, false)
})

test("fails closed for malformed dynamic multipliers", async () => {
  const malformed = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PERCENT_PRICE",
      multiplierUp: "1.2",
      multiplierDown: "0",
      avgPriceMins: 5,
    }]),
    request: async () => ({
      data: {
        symbol: "ADAUSDT",
        referencePrice: "10",
        timestamp: 100,
      },
    }),
  }).then(() => null, (error) => error)

  assert.match(malformed.message, /greater than zero/)
})

test("fails closed when reference evidence belongs to another market", async () => {
  const mismatched = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PERCENT_PRICE",
      multiplierUp: "1.2",
      multiplierDown: "0.8",
      avgPriceMins: 5,
    }]),
    request: async () => ({
      data: {
        symbol: "OTHERUSDT",
        referencePrice: "10",
        timestamp: 100,
      },
    }),
  }).then(() => null, (error) => error)

  assert.match(mismatched.message, /mismatched market identity/)
})

test("fails closed when the available average-price window differs from the active constraint", async () => {
  const unavailableWindow = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PERCENT_PRICE",
      multiplierUp: "1.2",
      multiplierDown: "0.8",
      avgPriceMins: 1,
    }]),
    request: async ({ method }) => {
      if (method === "referencePrice") {
        const error = new Error("No reference price")
        error.code = -2043
        throw error
      }
      return {
        data: {
          symbol: "ADAUSDT",
          mins: 5,
          price: "10",
          closeTime: 200,
        },
      }
    },
  }).then(() => null, (error) => error)

  assert.match(unavailableWindow.message, /does not match the required 1-minute/)
})


test("accepts Binance avgPrice evidence without a response symbol because the request already scopes the market", async () => {
  const result = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PERCENT_PRICE",
      multiplierUp: "1.2",
      multiplierDown: "0.8",
      avgPriceMins: 5,
    }]),
    request: async ({ method, params }) => {
      if (method === "referencePrice") {
        const error = new Error("No reference price")
        error.code = -2043
        throw error
      }
      assert.deepEqual(params, { symbol: "ADAUSDT" },
        "The average-price request must remain scoped to the requested market.")
      return {
        data: {
          mins: 5,
          price: "10",
          closeTime: 200,
        },
      }
    },
  })

  assert.deepEqual(result, {
    status: "SUPPORTED",
    side: "SELL",
    minPrice: "8",
    maxPrice: "12",
    observedAt: 200,
    source: "AVERAGE_PRICE",
  }, "A valid Binance avgPrice response must resolve current SELL bounds even though the response omits symbol.")
})


test("rejects an average-price response that explicitly identifies a different market", async () => {
  const mismatch = await resolveDynamicOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
    exchangeInfo: exchangeInfo([{
      filterType: "PERCENT_PRICE",
      multiplierUp: "1.2",
      multiplierDown: "0.8",
      avgPriceMins: 5,
    }]),
    request: async ({ method }) => {
      if (method === "referencePrice") {
        const error = new Error("No reference price")
        error.code = -2043
        throw error
      }
      return {
        data: {
          symbol: "OTHERUSDT",
          mins: 5,
          price: "10",
          closeTime: 200,
        },
      }
    },
  }).then(() => null, (error) => error)

  assert.match(mismatch.message, /market\/window does not match/,
    "An explicit mismatched response market must remain a fail-closed price-evidence error.")
})
