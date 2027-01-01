import test from "node:test"
import assert from "node:assert/strict"
import {
  createMarketSpecification,
  decimalPlaces,
  mergeTokenSpecifications,
  resolvePairSpecifications,
  validateTokenSpecifications,
} from "./token-specifications.js"

const metadata = (overrides = {}) => ({
  symbol: "LINKUSDT",
  baseAsset: "LINK",
  quoteAsset: "USDT",
  tickSize: "0.00100000",
  stepSize: "0.01000000",
  ...overrides,
})

test("counts effective decimal places and rejects invalid exchange increments", () => {
  assert.equal(decimalPlaces("1.00000000"), 0, "Integer increments require zero decimal places.")
  assert.equal(decimalPlaces("0.01000000"), 2, "Trailing zeroes must not inflate quantity precision.")
  assert.equal(decimalPlaces("0.00010000"), 4, "Fractional increments must retain their effective scale.")
  assert.throws(() => decimalPlaces("0"), /must be positive/i, "A zero exchange increment must be rejected.")
  assert.throws(() => decimalPlaces("not-a-number"), /positive decimal string/i, "Malformed increments must be rejected.")
})

test("rejects malformed Binance metadata before constructing a market specification", () => {
  assert.throws(() => createMarketSpecification({ metadata: null }), /metadata must be an object/i)
  assert.throws(() => createMarketSpecification({ metadata: metadata({ symbol: "bad" }) }), /metadata.symbol/i)
  assert.throws(() => createMarketSpecification({ metadata: metadata({ baseAsset: "" }) }), /baseAsset and quoteAsset/i)
  assert.throws(() => createMarketSpecification({ metadata: metadata({ stepSize: "0" }) }), /must be positive/i)
})

test("validates registry root, token entries, market metadata, and precision values", () => {
  assert.throws(() => validateTokenSpecifications(null), /JSON object keyed by base asset/i)
  assert.throws(
    () => validateTokenSpecifications({ LINK: { baseAsset: "LINK" } }),
    /must contain a markets object/i,
    "Every token entry must contain its market map."
  )
  assert.throws(
    () => validateTokenSpecifications({
      LINK: { baseAsset: "LINK",
markets: { LINKUSDT: { quoteAsset: "",
pricePrecision: 3,
quantityPrecision: 2 } } },
    }),
    /malformed market metadata/i,
    "Every market must declare a normalized quote asset."
  )
  assert.throws(
    () => validateTokenSpecifications({
      LINK: { baseAsset: "LINK",
markets: { LINKUSDT: { quoteAsset: "USDT",
pricePrecision: -1,
quantityPrecision: 2 } } },
    }),
    /pricePrecision.*non-negative integer/i,
    "Precision values must be non-negative integers."
  )
})

test("derives market precision from the actual exchange increments", () => {
  const specification = createMarketSpecification({ metadata: metadata() })
  assert.deepEqual(specification, {
    baseAsset: "LINK",
    market: {
      quoteAsset: "USDT",
      pricePrecision: 3,
      quantityPrecision: 2,
    },
  }, "The market metadata must derive precision from PRICE_FILTER.tickSize and LOT_SIZE.stepSize.")
})

test("groups quote markets under one base-token entry without sharing pair-specific precision", () => {
  const first = mergeTokenSpecifications({
    tokenSpecifications: {},
    metadata: metadata(),
  })
  const combined = mergeTokenSpecifications({
    tokenSpecifications: first,
    metadata: metadata({
      symbol: "LINKFDUSD",
      quoteAsset: "FDUSD",
      tickSize: "0.01",
      stepSize: "0.001",
    }),
  })

  assert.deepEqual(Object.keys(combined), ["LINK"], "Multiple quote markets for one base asset must share one top-level token entry.")
  assert.deepEqual(combined.LINK.markets.LINKUSDT, {
    quoteAsset: "USDT",
    pricePrecision: 3,
    quantityPrecision: 2,
  }, "The first market's precision must remain unchanged.")
  assert.deepEqual(combined.LINK.markets.LINKFDUSD, {
    quoteAsset: "FDUSD",
    pricePrecision: 2,
    quantityPrecision: 3,
  }, "Each quote market must retain its own exchange-derived precision.")
})

test("preserves existing market specifications when new metadata is merged", () => {
  const existing = {
    LINK: {
      baseAsset: "LINK",
      markets: {
        LINKUSDT: { quoteAsset: "USDT",
pricePrecision: 3,
quantityPrecision: 2 },
        LINKFDUSD: { quoteAsset: "FDUSD",
pricePrecision: 3,
quantityPrecision: 2 },
      },
    },
    POL: {
      baseAsset: "POL",
      markets: {
        POLUSDT: { quoteAsset: "USDT",
pricePrecision: 4,
quantityPrecision: 1 },
      },
    },
  }
  const updated = mergeTokenSpecifications({
    tokenSpecifications: existing,
    metadata: metadata({ symbol: "LINKUSDT",
tickSize: "0.0001" }),
  })

  assert.equal(updated.LINK.markets.LINKUSDT.pricePrecision, 3, "Startup synchronization must never overwrite an existing operator-maintained market specification.")
  assert.deepEqual(updated.LINK.markets.LINKFDUSD, existing.LINK.markets.LINKFDUSD, "Refreshing one market must preserve sibling quote markets.")
  assert.deepEqual(updated.POL, existing.POL, "Refreshing one token must preserve every other token.")
  assert.equal(existing.LINK.markets.LINKUSDT.pricePrecision, 3, "Merging metadata must not mutate the caller's registry.")
})

test("resolves configured pairs from exact registry market keys", () => {
  const pairs = {
    LINKUSDT: { enabled: true,
investment: 100 },
    LINKFDUSD: { enabled: false,
investment: 200 },
  }
  const tokenSpecifications = mergeTokenSpecifications({
    tokenSpecifications: mergeTokenSpecifications({
      tokenSpecifications: {},
      metadata: metadata(),
    }),
    metadata: metadata({ symbol: "LINKFDUSD",
quoteAsset: "FDUSD",
tickSize: "0.01",
stepSize: "0.001" }),
  })
  const resolved = resolvePairSpecifications({ pairs,
tokenSpecifications })

  assert.deepEqual(resolved.LINKUSDT, {
    enabled: true,
    investment: 100,
    pricePrecision: 3,
    quantityPrecision: 2,
  }, "Runtime config must receive the exact precision belonging to LINKUSDT.")
  assert.deepEqual(resolved.LINKFDUSD, {
    enabled: false,
    investment: 200,
    pricePrecision: 2,
    quantityPrecision: 3,
  }, "Runtime config must receive the exact precision belonging to LINKFDUSD.")
  assert.equal(Object.hasOwn(pairs.LINKUSDT, "pricePrecision"), false, "Resolution must not mutate the operator-owned pair config.")
})

test("fails closed for missing markets, malformed token metadata, and duplicate market ownership", () => {
  assert.throws(
    () => resolvePairSpecifications({ pairs: null,
tokenSpecifications: {} }),
    /Strategy pairs must be an object/i,
    "Runtime pair configuration must be a symbol-keyed object."
  )
  assert.throws(
    () => resolvePairSpecifications({ pairs: { LINKUSDT: null },
tokenSpecifications: { LINK: { baseAsset: "LINK",
markets: { LINKUSDT: { quoteAsset: "USDT",
pricePrecision: 3,
quantityPrecision: 2 } } } } }),
    /Strategy pair LINKUSDT must be an object/i,
    "Each configured market must have a pair settings object."
  )
  assert.throws(
    () => resolvePairSpecifications({ pairs: { POLUSDT: {} },
tokenSpecifications: {} }),
    /missing token specification.*POLUSDT/i,
    "A configured market without metadata must block configuration loading.",
  )
  assert.throws(
    () => resolvePairSpecifications({
      pairs: { LINKUSDT: {} },
      tokenSpecifications: { LINK: { baseAsset: "POL",
markets: {} } },
    }),
    /baseAsset/i,
    "A token registry key must match its declared base asset.",
  )
  assert.throws(
    () => resolvePairSpecifications({
      pairs: { LINKUSDT: {} },
      tokenSpecifications: {
        LINK: { baseAsset: "LINK",
markets: { LINKUSDT: { quoteAsset: "USDT",
pricePrecision: 3,
quantityPrecision: 2 } } },
        LIN: { baseAsset: "LIN",
markets: { LINKUSDT: { quoteAsset: "KUSDT",
pricePrecision: 3,
quantityPrecision: 2 } } },
      },
    }),
    /multiple token entries/i,
    "One market symbol must not be claimed by multiple base-token entries.",
  )
})

test("rejects token registry entries whose market symbol disagrees with base and quote assets", () => {
  assert.throws(
    () => createMarketSpecification({ metadata: metadata({ symbol: "POLUSDT" }) }),
    /does not match baseAsset \+ quoteAsset/i,
    "Fresh exchange metadata must be internally consistent before it can be written."
  )
  assert.throws(
    () => resolvePairSpecifications({
      pairs: { LINKUSDT: {} },
      tokenSpecifications: {
        LINK: {
          baseAsset: "LINK",
          markets: {
            LINKUSDT: { quoteAsset: "FDUSD",
pricePrecision: 3,
quantityPrecision: 2 },
          },
        },
      },
    }),
    /does not match base asset LINK and quote asset FDUSD/i,
    "A market must be stored under the base and quote assets that actually form its symbol."
  )
})

test("rejects manually configured precision values instead of allowing stale duplicates", () => {
  const tokenSpecifications = mergeTokenSpecifications({ tokenSpecifications: {},
metadata: metadata() })
  assert.throws(
    () => resolvePairSpecifications({
      pairs: { LINKUSDT: { pricePrecision: 5 } },
      tokenSpecifications,
    }),
    /must not define pricePrecision or quantityPrecision/i,
    "Precision must have one authoritative source: the token specification registry.",
  )
})


test("validates the complete generated HYPEUSDT exchange metadata", () => {
  const registry = {
    HYPE: {
      baseAsset: "HYPE",
      markets: {
        HYPEUSDT: {
          quoteAsset: "USDT",
          pricePrecision: 2,
          quantityPrecision: 3,
          tradingRules: [
            {
              type: "PRICE_INCREMENT",
              status: "SUPPORTED",
              value: "0.01",
            },
            {
              type: "MIN_PRICE",
              status: "SUPPORTED",
              value: "0.01",
            },
            {
              type: "MAX_PRICE",
              status: "SUPPORTED",
              value: "10000",
            },
            {
              type: "QUANTITY_INCREMENT",
              status: "SUPPORTED",
              value: "0.001",
            },
            {
              type: "MIN_QUANTITY",
              status: "SUPPORTED",
              value: "0.001",
            },
            {
              type: "MAX_QUANTITY",
              status: "SUPPORTED",
              value: "9222449",
            },
            {
              type: "MIN_NOTIONAL",
              status: "SUPPORTED",
              value: "5",
            },
            {
              type: "MAX_NOTIONAL",
              status: "SUPPORTED",
              value: "9000000",
            },
          ],
          supportedOrderTypes: ["LIMIT", "LIMIT_MAKER", "MARKET", "STOP_LOSS", "STOP_LOSS_LIMIT", "TAKE_PROFIT", "TAKE_PROFIT_LIMIT"],
          unvalidatedConstraints: [
            {
              type: "DYNAMIC_PRICE_BAND",
              scope: "SYMBOL",
              sourceFilterType: "PERCENT_PRICE_BY_SIDE",
            },
            {
              type: "OPEN_ORDER_COUNT_PER_MARKET",
              scope: "ACCOUNT",
              sourceFilterType: "MAX_NUM_ORDERS",
            },
          ],
        },
      },
    },
  }
  assert.equal(validateTokenSpecifications(registry), registry)
})
