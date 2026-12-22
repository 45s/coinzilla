import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Market, Money, TradingRules } from "@coinzilla/entities"
import { resolveLegacyPositionReducerSellPriceBounds } from "./resolve-sell-order-price-bounds.js"

const baseAsset = new Asset({
  id: "ada",
  code: "ADA",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "venue-a",
  symbol: "ADAUSDT",
  baseAsset,
  quoteAsset,
})
const marketMetadata = {
  market,
  unvalidatedConstraints: [{
    type: "DYNAMIC_PRICE_BAND",
    scope: "SYMBOL",
  }],
  tradingRules: new TradingRules({
    market,
    constraints: [{
      type: "PRICE_INCREMENT",
      status: "SUPPORTED",
      value: new Money({
        amount: "0.01",
        asset: quoteAsset,
      }),
    }],
  }),
}
const action = ({ price = "10", floor = "9.50" } = {}) => ({
  side: "SELL",
  price,
  plan: {
    price: floor,
  },
})

test("leaves actions untouched when the market has no dynamic price constraint", async () => {
  const input = action()
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {},
    marketMetadata: { market },
    action: input,
  })
  assert.equal(result.status, "READY")
  assert.equal(result.action, input)
})

test("defers when dynamic bounds are required but the broker cannot provide them", async () => {
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {},
    marketMetadata,
    action: action(),
  })
  assert.equal(result.status, "DEFERRED")
  assert.equal(result.reasonCode, "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE")
})

test("raises the SELL price to the current permitted lower bound without weakening profitability", async () => {
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "10.05",
          maxPrice: "12",
          observedAt: 100,
        },
      }),
    },
    marketMetadata,
    action: action({
      price: "9.80",
      floor: "9.50",
    }),
  })
  assert.equal(result.status, "READY")
  assert.equal(result.action.price, "10.05")
  assert.equal(result.action.plan.price, "9.50")
})

test("caps an overly aggressive price at the permitted upper bound when profitability remains intact", async () => {
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "8",
          maxPrice: "10.05",
          observedAt: 100,
        },
      }),
    },
    marketMetadata,
    action: action({
      price: "10.20",
      floor: "9.50",
    }),
  })
  assert.equal(result.status, "READY")
  assert.equal(result.action.price, "10.05")
})

test("defers rather than weakening the profitable floor when the allowed interval is below it", async () => {
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "8",
          maxPrice: "9.49",
          observedAt: 100,
        },
      }),
    },
    marketMetadata,
    action: action({
      price: "10",
      floor: "9.50",
    }),
  })
  assert.equal(result.status, "DEFERRED")
  assert.equal(result.reasonCode, "PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS")
})

test("defers when no valid tick-aligned price exists inside the profitable interval", async () => {
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "9.501",
          maxPrice: "9.509",
          observedAt: 100,
        },
      }),
    },
    marketMetadata,
    action: action("10", "9.50"),
  })
  assert.equal(result.status, "DEFERRED")
  assert.equal(result.reasonCode, "NO_TICK_ALIGNED_PROFITABLE_SELL_PRICE")
})

test("defers when the current broker interval is unavailable or malformed", async () => {
  const unavailable = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: false,
        errors: [new Error("stale reference data")],
      }),
    },
    marketMetadata,
    action: action(),
  })
  assert.equal(unavailable.status, "DEFERRED")

  const malformed = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "NaN",
        },
      }),
    },
    marketMetadata,
    action: action(),
  })
  assert.equal(malformed.status, "DEFERRED")
  assert.equal(malformed.reasonCode, "DYNAMIC_ORDER_PRICE_BOUNDS_INVALID")
})

test("checks fresh broker bounds even when startup metadata did not advertise a dynamic band", async () => {
  let calls = 0
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => {
        calls += 1
        return {
          ok: true,
          data: {
            status: "SUPPORTED",
            minPrice: "10.05",
            maxPrice: "12",
            observedAt: 100,
          },
        }
      },
    },
    marketMetadata: {
      ...marketMetadata,
      unvalidatedConstraints: [],
    },
    action: action("9.80", "9.50"),
  })

  assert.equal(calls, 1)
  assert.equal(result.status, "READY")
  assert.equal(result.action.price, "10.05")
})

test("leaves non-SELL actions unchanged without querying broker bounds", async () => {
  const input = {
    side: "BUY",
    price: "9.80",
  }
  let calls = 0
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => {
        calls += 1
        return { ok: false }
      },
    },
    marketMetadata,
    action: input,
  })

  assert.equal(result.status, "READY")
  assert.equal(result.action, input)
  assert.equal(calls, 0)
})

test("defers when the broker throws while resolving current price bounds", async () => {
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => {
        throw new Error("current reference data unavailable")
      },
    },
    marketMetadata,
    action: action(),
  })

  assert.equal(result.status, "DEFERRED")
  assert.equal(result.reasonCode, "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE")
  assert.match(result.explanation, /current reference data unavailable/)
})

test("accepts an explicit broker response that dynamic price bounds do not apply to", async () => {
  const result = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: { status: "NOT_APPLICABLE" },
      }),
    },
    marketMetadata,
    action: action(),
  })

  assert.equal(result.status, "READY")
  assert.equal(result.action.price, "10")
  assert.deepEqual(result.bounds, { status: "NOT_APPLICABLE" })
})

test("defers unsupported broker bounds and missing validated price increments", async () => {
  const unsupported = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: { status: "UNSUPPORTED" },
      }),
    },
    marketMetadata,
    action: action(),
  })
  assert.equal(unsupported.status, "DEFERRED")
  assert.equal(unsupported.reasonCode, "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE")

  const noIncrement = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "10",
          maxPrice: "12",
        },
      }),
    },
    marketMetadata: {
      market,
      unvalidatedConstraints: [],
    },
    action: action(),
  })
  assert.equal(noIncrement.status, "DEFERRED")
  assert.equal(noIncrement.reasonCode, "DYNAMIC_ORDER_PRICE_INCREMENT_UNAVAILABLE")

  const unsupportedIncrement = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "10",
          maxPrice: "12",
        },
      }),
    },
    marketMetadata: {
      market,
      tradingRules: { constraints: [] },
    },
    action: action(),
  })
  assert.equal(unsupportedIncrement.status, "DEFERRED")
  assert.equal(unsupportedIncrement.reasonCode, "DYNAMIC_ORDER_PRICE_INCREMENT_UNAVAILABLE")
})

test("defers malformed, non-positive, and empty broker price intervals", async () => {
  const empty = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
        },
      }),
    },
    marketMetadata,
    action: action(),
  })
  assert.equal(empty.status, "DEFERRED")
  assert.equal(empty.reasonCode, "DYNAMIC_ORDER_PRICE_BOUNDS_INVALID")

  const nonPositive = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "0",
          maxPrice: "12",
        },
      }),
    },
    marketMetadata,
    action: action(),
  })
  assert.equal(nonPositive.status, "DEFERRED")
  assert.equal(nonPositive.reasonCode, "DYNAMIC_ORDER_PRICE_BOUNDS_INVALID")

  const invalidIncrement = await resolveLegacyPositionReducerSellPriceBounds({
    broker: {
      getOrderPriceBounds: async () => ({
        ok: true,
        data: {
          status: "SUPPORTED",
          minPrice: "10",
          maxPrice: "12",
        },
      }),
    },
    marketMetadata: {
      market,
      tradingRules: {
        constraints: [{
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: { amount: "not-a-decimal" },
        }],
      },
    },
    action: action(),
  })
  assert.equal(invalidIncrement.status, "DEFERRED")
  assert.equal(invalidIncrement.reasonCode, "DYNAMIC_ORDER_PRICE_INCREMENT_UNAVAILABLE")
})
