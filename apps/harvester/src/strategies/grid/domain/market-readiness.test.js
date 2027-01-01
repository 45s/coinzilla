import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import {
  GRID_MARKET_READINESS_ERROR_CODES,
  GridMarketReadinessError,
  validateGridMarketTradingReadiness,
} from "./market-readiness.js"

const baseAsset = new Asset({
  id: "asset:HYPE",
  code: "HYPE",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "HYPEUSDT",
  baseAsset,
  quoteAsset,
})

function createMetadata({ supportedOrderTypes = ["LIMIT"] } = {}) {
  return {
    market,
    tradingRules: new TradingRules({
      market,
      constraints: [
        {
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: new Money({
            amount: "0.01000000",
            asset: quoteAsset,
          }),
        },
        {
          type: "QUANTITY_INCREMENT",
          status: "SUPPORTED",
          value: new Quantity({
            amount: "0.00100000",
            asset: baseAsset,
          }),
        },
        {
          type: "MIN_QUANTITY",
          status: "SUPPORTED",
          value: new Quantity({
            amount: "0.00100000",
            asset: baseAsset,
          }),
        },
        {
          type: "MIN_NOTIONAL",
          status: "SUPPORTED",
          value: new Money({
            amount: "5",
            asset: quoteAsset,
          }),
        },
        {
          type: "MAX_QUANTITY",
          status: "SUPPORTED",
          value: new Quantity({
            amount: "100",
            asset: baseAsset,
          }),
        },
      ],
    }),
    supportedOrderTypes,
    unvalidatedConstraints: [],
  }
}

function createPair(overrides = {}) {
  return {
    minRangePrice: "63",
    maxRangePrice: "73",
    levels: 20,
    investmentLimit: "500",
    fees: {
      makerRate: "0.001",
      takerRate: "0.001",
    },
    ...overrides,
  }
}

test("validates Grid level orders with its total investment budget and LIMIT order contract", () => {
  const result = validateGridMarketTradingReadiness({
    symbol: "HYPEUSDT",
    pairConfig: createPair(),
    marketMetadata: createMetadata(),
  })
  assert.equal(result.market, market)
  assert.equal(result.orderType, "LIMIT")
  assert.equal(result.tradingRules.constraints.length, 5)
  assert.equal(result.pricePrecision, 2)
  assert.equal(result.quantityPrecision, 3)
})

test("rejects a Grid market when the exchange does not support LIMIT orders", () => {
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: "HYPEUSDT",
      pairConfig: createPair(),
      marketMetadata: createMetadata({
        supportedOrderTypes: ["LIMIT_MAKER"],
      }),
    }),
    (error) => error instanceof GridMarketReadinessError &&
      error.code === GRID_MARKET_READINESS_ERROR_CODES.UNSUPPORTED_ORDER_TYPE,
  )
})

test("rejects a Grid budget that leaves an initial level below exchange MIN_NOTIONAL", () => {
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: "HYPEUSDT",
      pairConfig: createPair({
        investmentLimit: "100",
      }),
      marketMetadata: createMetadata(),
    }),
    (error) => error instanceof GridMarketReadinessError &&
      error.code === GRID_MARKET_READINESS_ERROR_CODES.BELOW_MIN_NOTIONAL &&
      error.context.symbol === "HYPEUSDT",
  )
})

test("rejects Grid quantities that do not align with the authoritative exchange quantity increment", () => {
  const metadata = createMetadata()
  metadata.tradingRules = new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.01000000",
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.005",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.005",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: quoteAsset,
        }),
      },
    ],
  })
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: "HYPEUSDT",
      pairConfig: createPair(),
      marketMetadata: metadata,
    }),
    (error) => error instanceof GridMarketReadinessError &&
      error.code === GRID_MARKET_READINESS_ERROR_CODES.QUANTITY_INCREMENT_MISMATCH,
  )
})


test("rejects invalid readiness arguments before reading exchange metadata", () => {
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: " ",
      pairConfig: createPair(),
      marketMetadata: createMetadata(),
    }),
    /requires a symbol/,
  )
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: "HYPEUSDT",
      pairConfig: null,
      marketMetadata: createMetadata(),
    }),
    /requires pairConfig/,
  )
})

test("rejects unsupported Grid readiness error codes", () => {
  assert.throws(
    () => new GridMarketReadinessError({
      code: "UNKNOWN",
      message: "invalid",
    }),
    /requires a supported code/,
  )
})

test("wraps missing exchange metadata in a structured Grid readiness error", () => {
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: "HYPEUSDT",
      pairConfig: createPair(),
      marketMetadata: null,
    }),
    (error) => error instanceof GridMarketReadinessError &&
      error.code === GRID_MARKET_READINESS_ERROR_CODES.INVALID_METADATA &&
      error.context.field === "marketMetadata" &&
      error.cause instanceof TypeError,
  )
})

test("wraps invalid Grid financial settings in a structured readiness error", () => {
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: "HYPEUSDT",
      pairConfig: createPair({
        investmentLimit: 500,
      }),
      marketMetadata: createMetadata(),
    }),
    (error) => error instanceof GridMarketReadinessError &&
      error.code === GRID_MARKET_READINESS_ERROR_CODES.INVALID_SETTINGS &&
      error.context.field === "settings",
  )
})

function createMetadataWithRules(constraints) {
  return {
    ...createMetadata(),
    tradingRules: new TradingRules({
      market,
      constraints,
    }),
  }
}

test("rejects a Grid level below exchange MIN_QUANTITY", () => {
  const metadata = createMetadataWithRules([
    {
      type: "PRICE_INCREMENT",
      status: "SUPPORTED",
      value: new Money({
        amount: "0.01",
        asset: quoteAsset,
      }),
    },
    {
      type: "QUANTITY_INCREMENT",
      status: "SUPPORTED",
      value: new Quantity({
        amount: "0.001",
        asset: baseAsset,
      }),
    },
    {
      type: "MIN_QUANTITY",
      status: "SUPPORTED",
      value: new Quantity({
        amount: "1000",
        asset: baseAsset,
      }),
    },
    {
      type: "MIN_NOTIONAL",
      status: "SUPPORTED",
      value: new Money({
        amount: "5",
        asset: quoteAsset,
      }),
    },
  ])
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: "HYPEUSDT",
      pairConfig: createPair(),
      marketMetadata: metadata,
    }),
    (error) => error instanceof GridMarketReadinessError &&
      error.code === GRID_MARKET_READINESS_ERROR_CODES.BELOW_MIN_QUANTITY,
  )
})

test("rejects a Grid level above exchange MAX_QUANTITY", () => {
  const metadata = createMetadataWithRules([
    {
      type: "PRICE_INCREMENT",
      status: "SUPPORTED",
      value: new Money({
        amount: "0.01",
        asset: quoteAsset,
      }),
    },
    {
      type: "QUANTITY_INCREMENT",
      status: "SUPPORTED",
      value: new Quantity({
        amount: "0.001",
        asset: baseAsset,
      }),
    },
    {
      type: "MIN_QUANTITY",
      status: "SUPPORTED",
      value: new Quantity({
        amount: "0.001",
        asset: baseAsset,
      }),
    },
    {
      type: "MIN_NOTIONAL",
      status: "SUPPORTED",
      value: new Money({
        amount: "5",
        asset: quoteAsset,
      }),
    },
    {
      type: "MAX_QUANTITY",
      status: "SUPPORTED",
      value: new Quantity({
        amount: "0.001",
        asset: baseAsset,
      }),
    },
  ])
  assert.throws(
    () => validateGridMarketTradingReadiness({
      symbol: "HYPEUSDT",
      pairConfig: createPair(),
      marketMetadata: metadata,
    }),
    (error) => error instanceof GridMarketReadinessError &&
      error.code === GRID_MARKET_READINESS_ERROR_CODES.ABOVE_MAX_QUANTITY,
  )
})

test("does not apply an exchange MAX_QUANTITY bound when that filter is unsupported", () => {
  const metadata = createMetadataWithRules([
    {
      type: "PRICE_INCREMENT",
      status: "SUPPORTED",
      value: new Money({
        amount: "0.01",
        asset: quoteAsset,
      }),
    },
    {
      type: "QUANTITY_INCREMENT",
      status: "SUPPORTED",
      value: new Quantity({
        amount: "0.001",
        asset: baseAsset,
      }),
    },
    {
      type: "MIN_QUANTITY",
      status: "SUPPORTED",
      value: new Quantity({
        amount: "0.001",
        asset: baseAsset,
      }),
    },
    {
      type: "MIN_NOTIONAL",
      status: "SUPPORTED",
      value: new Money({
        amount: "5",
        asset: quoteAsset,
      }),
    },
    {
      type: "MAX_QUANTITY",
      status: "UNSUPPORTED",
      value: new Quantity({
        amount: "0.001",
        asset: baseAsset,
      }),
    },
  ])
  const result = validateGridMarketTradingReadiness({
    symbol: "HYPEUSDT",
    pairConfig: createPair(),
    marketMetadata: metadata,
  })
  assert.equal(result.orderType, "LIMIT")
})
