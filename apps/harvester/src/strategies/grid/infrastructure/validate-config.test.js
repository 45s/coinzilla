import assert from "node:assert/strict"
import test from "node:test"
import { validateGridConfiguration } from "./validate-config.js"

function createPair(overrides = {}) {
  return {
    enabled: true,
    broker: "binance",
    tradingEnvironment: "testnet",
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    fees: {
      makerRate: "0.001",
      takerRate: "0.001",
    },
    pricePrecision: 2,
    quantityPrecision: 5,
    ...overrides,
  }
}

function createConfig({ enabled = true, pair = createPair(), pairs } = {}) {
  return {
    strategies: {
      grid: {
        enabled,
        pairs: pairs ?? { BTCUSDT: pair },
      },
    },
  }
}

test("accepts an enabled Grid market with token-derived exchange precision", () => {
  const config = createConfig()
  assert.equal(validateGridConfiguration(config), undefined)
})

test("accepts disabled Grid presets without requiring executable market sizing", () => {
  const config = createConfig({
    enabled: false,
    pair: {
      enabled: false,
      tradingEnvironment: "testnet",
    },
  })
  assert.equal(validateGridConfiguration(config), undefined)
})

test("does nothing when Grid is absent", () => {
  assert.equal(validateGridConfiguration({ strategies: {} }), undefined)
})

test("rejects malformed strategy records, unsupported keys and invalid enable flags", () => {
  assert.throws(() => validateGridConfiguration({ strategies: { grid: null } }))
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: {
       enabled: false,
       tradingEnvironment: "testnet",
       sizePrecision: 5,
     },
  })), /supported Grid market setting/)
  assert.throws(() => validateGridConfiguration({
    strategies: {
       grid: {
         enabled: true,
         pairs: {},
         unexpected: true,
       },
     },
  }), /only enabled and pairs are supported/)
  assert.throws(() => validateGridConfiguration({
    strategies: {
       grid: {
         enabled: "yes",
         pairs: {},
       },
     },
  }))
  assert.throws(() => validateGridConfiguration({
    strategies: {
       grid: {
         enabled: true,
         pairs: null,
       },
     },
  }))
})

test("rejects unsupported pair shape and trading environments", () => {
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: null,
  })))
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: {
       enabled: true,
       tradingEnvironment: "paper",
     },
  })), /testnet, live, or both/)
})

test("rejects invalid broker and every missing or non-finite numeric market field", () => {
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ broker: "other" }),
  })), /configured Binance broker/)
  for (const field of [
    "minRangePrice",
    "maxRangePrice",
    "levels",
    "investmentLimit",
    "pricePrecision",
    "quantityPrecision",
  ]) {
    assert.throws(() => validateGridConfiguration(createConfig({
      pair: createPair({ [field]: Number.NaN }),
    })), new RegExp(field))
  }
})

test("rejects invalid range, level count and investmentLimit", () => {
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ minRangePrice: "0" }),
  })), /positive range/)
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ maxRangePrice: "10" }),
  })), /positive range/)
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ levels: 0 }),
  })), /positive level count/)
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ investmentLimit: "0" }),
  })), /positive total quote-asset investmentLimit/)
})

test("rejects invalid exchange precision values and operator-owned legacy precision", () => {
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ pricePrecision: -1 }),
  })), /integer from 0 to 100 exchange price precision/)
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ quantityPrecision: -1 }),
  })), /integer from 0 to 100 exchange quantity precision/)
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ pricePrecision: 101 }),
  })), /integer from 0 to 100 exchange price precision/)
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ quantityPrecision: 101 }),
  })), /integer from 0 to 100 exchange quantity precision/)
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ precision: 5 }),
  })), /supported Grid market setting/)
})


test("requires exact approved maker/taker fee rates for every enabled Grid market", () => {
  assert.equal(validateGridConfiguration(createConfig()), undefined)
  for (const fees of [
    undefined,
    { makerRate: "0.001" },
    {
      makerRate: "0.001",
      takerRate: "not-a-rate",
    },
    {
      makerRate: "-0.001",
      takerRate: "0.001",
    },
    {
      makerRate: "0.001",
      takerRate: "1",
    },
    {
      makerRate: "0.001",
      takerRate: "0.001",
      thirdAssetRate: "0.0001",
    },
  ]) {
    assert.throws(() => validateGridConfiguration(createConfig({
      pair: createPair({ fees }),
    })), /fees/)
  }
})

test("validates optional volatility and external-order policies", () => {
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ enableVolatilityProtection: "true" }),
  })))
  assert.throws(() => validateGridConfiguration(createConfig({
    pair: createPair({ externalOrdersPolicy: "adopt" }),
  })), /ignore or block/)
  assert.equal(validateGridConfiguration(createConfig({
    pair: createPair({
      enableVolatilityProtection: true,
      externalOrdersPolicy: "ignore",
    }),
  })), undefined)
})

test("keeps enabled Grid pair presets inactive when the global Grid strategy is disabled", () => {
  const config = createConfig({
    enabled: false,
    pair: createPair(),
  })
  assert.equal(
    validateGridConfiguration(config),
    undefined,
    "A disabled global Grid strategy must ignore enabled pair presets instead of blocking Harvester startup.",
  )
})

test("requires at least one enabled pair when the global Grid strategy is enabled", () => {
  assert.throws(() => validateGridConfiguration(createConfig({
    enabled: true,
    pairs: {},
  })), /at least one explicitly enabled Grid market/)
})
