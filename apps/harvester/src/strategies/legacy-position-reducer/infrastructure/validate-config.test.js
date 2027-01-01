import assert from "node:assert/strict"
import test from "node:test"
import { BROKER_IDS } from "../../../shared/domain/broker-identifiers.js"
import { validateLegacyPositionReducerConfiguration } from "./validate-config.js"

function createPair(overrides = {}) {
  return {
    enabled: true,
    tradingEnvironment: "testnet",
    enableVolatilityProtection: true,
    externalOrdersPolicy: "ignore",
    orderQuantity: "1",
    minProfit: 0.2,
    priceStepPercent: 0.3,
    fees: {
      makerRate: "0.001",
      takerRate: "0.001"
    },
    investmentLimit: "100",
    legacyPosition: {
      invested: 100,
      quantity: 100,
    },
    sellQuantity: 1,
    pricePrecision: 2,
    quantityPrecision: 2,
    ...overrides,
  }
}

function createConfig({
  strategy,
  pairs
} = {}) {
  return {
    strategies: {
      "legacy-position-reducer": strategy === undefined ? {
        enabled: true,
        pairs: pairs ?? {
          BTCUSDT: createPair(),
        },
      } : strategy,
    },
  }
}

test("does not validate inactive LPR pair settings when the strategy is globally disabled", () => {
  assert.doesNotThrow(() => validateLegacyPositionReducerConfiguration(createConfig({
    strategy: {
      enabled: false,
      pairs: {
        BTCUSDT: {
          enabled: true,
        },
        FUTUREUSDT: {
          enabled: false,
        },
      },
    },
  })), "Disabled LPR presets must not block another strategy from starting.")
})

test("accepts supported LPR configuration and allows the strategy section to be absent", () => {
  assert.doesNotThrow(() => validateLegacyPositionReducerConfiguration(createConfig()))
  assert.doesNotThrow(() => validateLegacyPositionReducerConfiguration({ strategies: {} }))
})

test("rejects unsupported strategy keys, malformed strategy records and empty enabled pair sets", () => {
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(createConfig({
      strategy: {
         enabled: true,
         pairs: {},
         recovery: {},
       },
    })),
    /only enabled and pairs are supported/,
  )
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(createConfig({ strategy: null })),
  )
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(createConfig({
      strategy: {
         enabled: true,
         pairs: {},
       },
    })),
    /at least one explicitly authorized market/,
  )
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(createConfig({
      strategy: {
         enabled: true,
         pairs: {
           BTCUSDT: createPair({ enabled: false }),
         },
       },
    })),
    /at least one enabled Legacy Position Reducer market/,
  )
})

test("rejects malformed pair identity, unsupported environments and external-order policies", () => {
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(createConfig({
      pairs: { BTCUSDT: null },
    })),
  )
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(createConfig({
      pairs: { "": createPair() },
    })),
    /non-empty pair symbols/,
  )
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(createConfig({
      pairs: { BTCUSDT: createPair({ tradingEnvironment: "production" }) },
    })),
    /testnet, live, or both/,
  )
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(createConfig({
      pairs: { BTCUSDT: createPair({ externalOrdersPolicy: "allow-all" }) },
    })),
    /ignore or block/,
  )
})

test("rejects unsupported trading quantities, profitability, price steps, fees and investment", () => {
  for (const overrides of [
    { orderQuantity: "0" },
    { minProfit: 0 },
    { priceStepPercent: 100 },
    { fees: {
      makerRate: "1",
      takerRate: "0.001"
    } },
    { fees: {
      makerRate: "0.001",
      takerRate: "-0.001"
    } },
    { investmentLimit: "0" },
  ]) {
    assert.throws(
      () => validateLegacyPositionReducerConfiguration(createConfig({
        pairs: { BTCUSDT: createPair(overrides) },
      })),
    )
  }
})

test("rejects invalid legacy inventory and sell authorization", () => {
  for (const overrides of [
    { legacyPosition: null },
    { legacyPosition: {
      invested: 0,
      quantity: 100,
    } },
    { legacyPosition: {
      invested: 100,
      quantity: 0,
    } },
    { sellQuantity: 101 },
    { sellQuantity: -1 },
  ]) {
    assert.throws(
      () => validateLegacyPositionReducerConfiguration(createConfig({
        pairs: { BTCUSDT: createPair(overrides) },
      })),
    )
  }
})

test("rejects invalid pair precision", () => {
  for (const overrides of [
    { pricePrecision: 1.5 },
    { quantityPrecision: -1 },
  ]) {
    assert.throws(
      () => validateLegacyPositionReducerConfiguration(createConfig({
        pairs: { BTCUSDT: createPair(overrides) },
      })),
    )
  }
})

test("accepts known broker selectors and rejects unknown selectors on LPR markets", () => {
  const config = createConfig()
  const pair = config.strategies["legacy-position-reducer"].pairs.BTCUSDT
  pair.broker = BROKER_IDS.BINANCE
  assert.doesNotThrow(() => validateLegacyPositionReducerConfiguration(config))
  pair.broker = "bitunix"
  assert.throws(
    () => validateLegacyPositionReducerConfiguration(config),
    /\.broker.*binance/i,
  )
})
