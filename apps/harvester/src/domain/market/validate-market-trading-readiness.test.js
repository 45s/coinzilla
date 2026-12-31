import { SystemCustomError } from "@coinzilla/utils"
import test from "node:test"
import assert from "node:assert/strict"
import {
  Asset,
  Market,
  Money,
  Quantity,
  TradingRules
} from "@coinzilla/entities"
import { validateMarketTradingReadiness } from "./validate-market-trading-readiness.js"
import { UnvalidatedMarketExchangeConstraintsError } from "./errors/unvalidated-market-exchange-constraints-error.js"

const baseAsset = new Asset({ id: "doge",
code: "DOGE" })
const quoteAsset = new Asset({ id: "usdt",
code: "USDT" })
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})
const makeMetadata = ({
  market: metadataMarket = market,
  supportedOrderTypes = ["LIMIT", "LIMIT_MAKER"],
  omitRule,
} = {}) => ({
  market: metadataMarket,
  tradingRules: new TradingRules({
    market,
    constraints: [
      { type: "PRICE_INCREMENT",
status: "SUPPORTED",
value: new Money({ amount: "0.001",
asset: quoteAsset }) },
      { type: "QUANTITY_INCREMENT",
status: "SUPPORTED",
value: new Quantity({ amount: "1",
asset: baseAsset }) },
      ...(omitRule === "MIN_QUANTITY" ? [] : [
        { type: "MIN_QUANTITY",
status: "SUPPORTED",
value: new Quantity({ amount: "1",
asset: baseAsset }) },
      ]),
      ...(omitRule === "MIN_NOTIONAL" ? [] : [
        { type: "MIN_NOTIONAL",
status: "SUPPORTED",
value: new Money({ amount: "5",
asset: quoteAsset }) },
      ]),
      { type: "MAX_QUANTITY",
status: "SUPPORTED",
value: new Quantity({ amount: "1000",
asset: baseAsset }) },
    ],
  }),
  supportedOrderTypes,
  unvalidatedConstraints: [],
})

const pairConfig = {
  fees: {
    makerRate: "0",
    takerRate: "0.001",
  },
  investmentLimit: "100",
  orderQuantity: "100",
}

test("accepts a market with required increments, quantity/notional minimums and LIMIT_MAKER support", () => {
  const result = validateMarketTradingReadiness({
    symbol: "DOGEUSDT",
    pairConfig,
    marketMetadata: makeMetadata(),
  })

  assert.equal(result.market, market)
  assert.equal(result.orderType, "LIMIT_MAKER")
  assert.ok(result.tradingRules instanceof TradingRules)
  assert.deepEqual(result.supportedOrderTypes, ["LIMIT", "LIMIT_MAKER"])
})

test("selects regular LIMIT when configured maker commission is non-zero", () => {
  const result = validateMarketTradingReadiness({
    symbol: "DOGEUSDT",
    pairConfig: { ...pairConfig,
fees: {
  makerRate: "0.00075",
  takerRate: "0.002"
} },
    marketMetadata: makeMetadata({ supportedOrderTypes: ["LIMIT"] }),
  })
  assert.equal(result.orderType, "LIMIT")
})

test("fails closed when a required trading rule is missing or unsupported", () => {
  for (const omitRule of ["MIN_QUANTITY", "MIN_NOTIONAL"]) {
    assert.throws(
      () => validateMarketTradingReadiness({
        symbol: "DOGEUSDT",
        pairConfig,
        marketMetadata: makeMetadata({ omitRule }),
      }),
      new RegExp(`Required exchange trading rule is unavailable: ${  omitRule}`),
    )
  }
})

test("fails closed when the exchange does not support the configured order type", () => {
  assert.throws(
    () => validateMarketTradingReadiness({
      symbol: "DOGEUSDT",
      pairConfig,
      marketMetadata: makeMetadata({ supportedOrderTypes: ["LIMIT"] }),
    }),
    /does not support required LIMIT_MAKER/,
  )
})

test("rejects mismatched market, rules, and invalid configuration", () => {
  const otherMarket = new Market({
    venue: "binance",
    symbol: "ETHUSDT",
    baseAsset: new Asset({ id: "eth",
code: "ETH" }),
    quoteAsset,
  })
  assert.throws(
    () => validateMarketTradingReadiness({
      symbol: "DOGEUSDT",
      pairConfig,
      marketMetadata: makeMetadata({ market: otherMarket }),
    }),
    /Market metadata symbol/,
  )
  assert.throws(() => validateMarketTradingReadiness({
    symbol: "DOGEUSDT",
    pairConfig: {
      ...pairConfig,
      fees: {
        makerRate: "-0.01",
        takerRate: "0.001",
      },
    },
    marketMetadata: makeMetadata(),
  }), /makerRate/)
  assert.throws(() => validateMarketTradingReadiness({
    symbol: "DOGEUSDT",
    pairConfig: {
      ...pairConfig,
      fees: {
        makerRate: "1",
        takerRate: "0.001",
      },
    },
    marketMetadata: makeMetadata(),
  }), /makerRate/)
  assert.throws(() => validateMarketTradingReadiness({
    symbol: "DOGEUSDT",
    pairConfig: {
      ...pairConfig,
      fees: {
        makerRate: "0",
        takerRate: "1",
      },
    },
    marketMetadata: makeMetadata(),
  }), /takerRate/)
  assert.throws(() => validateMarketTradingReadiness({
    symbol: "DOGEUSDT",
    pairConfig,
    marketMetadata: {},
  }), /canonical Market/)
})

test("enforces exchange quantity limits at exact boundaries and immediately outside them", () => {
  const scenarios = [
    {
      name: "one increment below MIN_QUANTITY",
      orderQuantity: "0.99",
      expectedRule: "MIN_QUANTITY",
    },
    {
      name: "exact MIN_QUANTITY",
      orderQuantity: "1",
    },
    {
      name: "exact MAX_QUANTITY",
      orderQuantity: "1000",
    },
    {
      name: "one increment above MAX_QUANTITY",
      orderQuantity: "1001",
      expectedRule: "MAX_QUANTITY",
    },
  ]

  for (const scenario of scenarios) {
    const evaluate = () => validateMarketTradingReadiness({
      symbol: "DOGEUSDT",
      pairConfig: { ...pairConfig,
orderQuantity: scenario.orderQuantity },
      marketMetadata: makeMetadata(),
    })

    if (scenario.expectedRule) {
      assert.throws(
        evaluate,
        new RegExp(scenario.expectedRule),
        `The ${  scenario.name  } configuration must be rejected after exchange-step rounding.`,
      )
    } else {
      assert.doesNotThrow(
        evaluate,
        `The ${  scenario.name  } configuration is an inclusive supported boundary.`,
      )
    }
  }
})

test("accepts exact MIN_NOTIONAL equality and a configured quantity that rounds down to MAX_QUANTITY", () => {
  const metadata = makeMetadata()
  const result = validateMarketTradingReadiness({
    symbol: "DOGEUSDT",
    pairConfig: { ...pairConfig,
orderQuantity: "1000.9",
investmentLimit: "5" },
    marketMetadata: metadata,
  })

  assert.equal(
    result.market,
    market,
    "The enabled pair must remain bound to its canonical market when readiness boundaries are exactly satisfied.",
  )
  assert.equal(
    result.orderType,
    "LIMIT_MAKER",
    "A zero maker fee must preserve the configured post-only order type at the readiness boundary.",
  )
  assert.deepEqual(
    result.supportedOrderTypes,
    ["LIMIT", "LIMIT_MAKER"],
    "Readiness must return the exchange-supported order types unchanged.",
  )
  assert.equal(
    result.tradingRules,
    metadata.tradingRules,
    "The validated rules must remain bound to the same canonical Market metadata.",
  )
  assert.equal(
    Object.isFrozen(result.supportedOrderTypes),
    true,
    "The returned supported-order-type list must remain immutable.",
  )
})

test("enforces MIN_NOTIONAL at exact equality and immediately below the configured investment", () => {
  assert.doesNotThrow(
    () => validateMarketTradingReadiness({
      symbol: "DOGEUSDT",
      pairConfig: { ...pairConfig,
investmentLimit: "5" },
      marketMetadata: makeMetadata(),
    }),
    "An investment exactly equal to the exchange MIN_NOTIONAL is admissible.",
  )
  assert.throws(
    () => validateMarketTradingReadiness({
      symbol: "DOGEUSDT",
      pairConfig: { ...pairConfig,
investmentLimit: "4.999" },
      marketMetadata: makeMetadata(),
    }),
    /investment.*MIN_NOTIONAL/,
    "An investment immediately below the exchange MIN_NOTIONAL must fail closed.",
  )
})


test("allows enabled markets with unsupported exchange constraints while retaining their diagnostics", () => {
  const unvalidatedConstraints = [
    { type: "DYNAMIC_PRICE_BAND",
scope: "SYMBOL",
sourceFilterType: "PERCENT_PRICE_BY_SIDE" },
    { type: "BASE_ASSET_POSITION_LIMIT",
scope: "ACCOUNT",
sourceFilterType: "MAX_POSITION" },
  ]
  const metadata = { ...makeMetadata(),
unvalidatedConstraints }

  const result = validateMarketTradingReadiness({
    symbol: "DOGEUSDT",
    pairConfig,
    marketMetadata: metadata,
  })

  assert.equal(result.market, market, "Unsupported exchange constraints must not prevent a correctly configured market from becoming ready.")
  assert.deepEqual(result.unvalidatedConstraints, unvalidatedConstraints, "Readiness must preserve unsupported filter descriptors for diagnostics and later investigation.")
  assert.equal(result.tradingRules.constraints.length, metadata.tradingRules.constraints.length, "Unsupported constraints must not be misrepresented as validated static TradingRules.")
})

test("rejects malformed unvalidated constraint metadata instead of treating it as an empty list", () => {
  assert.throws(
    () => validateMarketTradingReadiness({
      symbol: "DOGEUSDT",
      pairConfig,
      marketMetadata: { ...makeMetadata(),
unvalidatedConstraints: "unknown" },
    }),
    /unvalidatedConstraints must be an array/,
    "Malformed exchange-constraint metadata must close the readiness gate rather than be interpreted as no restrictions.",
  )
})


test("rejects incomplete context when constructing an unvalidated-market error", () => {
  assert.throws(
    () => new UnvalidatedMarketExchangeConstraintsError({ symbol: " ",
constraints: [] }),
    /requires a market symbol/,
    "A market-readiness error must not be constructed without the affected market identity.",
  )
  assert.throws(
    () => new UnvalidatedMarketExchangeConstraintsError({ symbol: "DOGEUSDT",
constraints: [] }),
    /requires at least one unvalidated exchange constraint/,
    "A market-readiness error must identify at least one concrete exchange constraint.",
  )
  assert.throws(
    () => new UnvalidatedMarketExchangeConstraintsError({ symbol: "DOGEUSDT",
constraints: [null] }),
    /descriptors must be objects/,
    "Malformed constraint entries must be rejected rather than hidden inside a diagnostic.",
  )
  assert.throws(
    () => new UnvalidatedMarketExchangeConstraintsError({
      symbol: "DOGEUSDT",
      constraints: [{ type: "DYNAMIC_PRICE_BAND",
scope: "SYMBOL" }],
    }),
    /require type, scope, and sourceFilterType/,
    "A constraint diagnostic must retain its source filter type as well as its canonical category and scope.",
  )
})


test("preserves typed market-readiness identity and a nested native cause", () => {
  const originalCause = new Error("exchange constraint evaluator unavailable")
  const error = new UnvalidatedMarketExchangeConstraintsError({
    symbol: "DOGEUSDT",
    constraints: [{
      type: "DYNAMIC_PRICE_BAND",
      scope: "SYMBOL",
      sourceFilterType: "PERCENT_PRICE_BY_SIDE",
    }],
    cause: originalCause,
  })

  assert.ok(error instanceof SystemCustomError, "Market readiness failures must use the shared structured error base.")
  assert.equal(error.name, "UnvalidatedMarketExchangeConstraintsError", "The concrete domain error name must remain stable.")
  assert.equal(error.code, "HARVESTER_MARKET_UNVALIDATED_EXCHANGE_CONSTRAINTS", "The catalogued market-readiness code must remain stable.")
  assert.equal(error.cause, originalCause, "Wrapping must preserve the original failure by identity.")
  assert.equal(error.context.stage, "MARKET_READINESS_VALIDATION", "The safe error context must identify the exact readiness stage.")
  assert.equal(error.context.symbol, "DOGEUSDT", "The safe error context must identify the affected market.")
})
