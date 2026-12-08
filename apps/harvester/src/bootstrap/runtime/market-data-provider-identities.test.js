import assert from "node:assert/strict"
import test from "node:test"
import {
  ensureHarvesterMarketDataProviderIdentities,
  resolveHarvesterRuntimeMarketDataMetadata,
} from "./market-data-provider-identities.js"

test("defaults market-data identity to the single configured account runtime", () => {
  const identity = {
    providerInstanceId: "binance:testnet:primary",
    providerType: "binance",
    accountId: "account-primary",
  }
  const startup = {
    pairs: {
      BTCUSDT: {},
      ETHUSDT: {},
    },
    tradingMode: "testnet",
  }

  ensureHarvesterMarketDataProviderIdentities({
    startup,
    portfolio: {
      accountRuntime: {
        identity,
      },
    },
  })

  assert.deepEqual(
    startup.marketDataProviderIdentities,
    {
      BTCUSDT: {
        ...identity,
        environment: "testnet",
      },
      ETHUSDT: {
        ...identity,
        environment: "testnet",
      },
    },
    "Single-provider startup must assign the account identity to every configured market",
  )
  assert.ok(
    Object.isFrozen(startup.marketDataProviderIdentities),
    "Default market-data provider identities must be immutable",
  )
  assert.ok(
    Object.isFrozen(startup.marketDataProviderIdentities.BTCUSDT),
    "Each default market-data provider identity must be immutable",
  )
})

test("requires explicit source identities for multi-provider market-data routing", () => {
  const startup = {
    pairs: {
      BTCUSDT: {},
    },
    tradingMode: "testnet",
    getMarketDataBroker: () => ({}),
  }

  assert.throws(
    () => ensureHarvesterMarketDataProviderIdentities({
      startup,
      portfolio: {
        accountRuntime: {
          identity: {
            providerInstanceId: "binance-primary",
            providerType: "binance",
            accountId: "account-primary",
          },
        },
      },
    }),
    /explicit source identity for every execution market/,
    "Multi-provider routing must not infer source ownership from the execution account",
  )
})

test("preserves explicitly resolved provider identities", () => {
  const identities = Object.freeze({
    BTCUSDT: Object.freeze({
      providerInstanceId: "binance-primary",
      providerType: "binance",
    }),
  })
  const startup = {
    marketDataProviderIdentities: identities,
    getMarketDataBroker: () => ({}),
  }

  ensureHarvesterMarketDataProviderIdentities({
    startup,
    portfolio: {},
  })

  assert.equal(
    startup.marketDataProviderIdentities,
    identities,
    "Bootstrap must not replace the canonical provider identities resolved for each market",
  )
})

test("projects immutable source metadata and leaves a multi-provider aggregate identity unset", () => {
  const startup = {
    pairs: {
      BTCUSDT: {},
      ETHUSDT: {},
    },
    marketDataProviderIdentities: {
      BTCUSDT: {
        providerInstanceId: "binance-primary",
        providerType: "binance",
      },
      ETHUSDT: {
        providerInstanceId: "bitunix-secondary",
        providerType: "bitunix",
      },
    },
  }

  const metadata = resolveHarvesterRuntimeMarketDataMetadata({ startup })

  assert.deepEqual(
    metadata.executionSymbols,
    ["BTCUSDT", "ETHUSDT"],
    "Runtime metadata must retain configured execution markets when no explicit list is supplied",
  )
  assert.deepEqual(
    metadata.marketDataSources,
    {
      BTCUSDT: "binance-primary",
      ETHUSDT: "bitunix-secondary",
    },
    "Runtime market-data source IDs must be derived from canonical provider identities",
  )
  assert.deepEqual(
    metadata.marketDataProviderTypes,
    {
      BTCUSDT: "binance",
      ETHUSDT: "bitunix",
    },
    "Runtime provider types must be derived from canonical provider identities",
  )
  assert.equal(
    metadata.marketDataProviderInstanceId,
    null,
    "A multi-provider runtime must not claim one aggregate market-data provider identity",
  )
  assert.ok(
    Object.isFrozen(metadata.executionSymbols) &&
      Object.isFrozen(metadata.marketDataSources) &&
      Object.isFrozen(metadata.marketDataProviderTypes),
    "Runtime market-data metadata collections must be immutable",
  )
})

test("prefers explicit runtime market-data metadata", () => {
  const startup = {
    pairs: {
      BTCUSDT: {},
      ETHUSDT: {},
    },
    executionSymbols: ["ETHUSDT"],
    marketDataProviderIdentities: {},
    marketDataSources: {
      ETHUSDT: "explicit-source",
    },
    marketDataProviderTypes: {
      ETHUSDT: "explicit-type",
    },
    marketDataProviderInstanceId: "explicit-provider",
  }

  const metadata = resolveHarvesterRuntimeMarketDataMetadata({ startup })

  assert.deepEqual(
    metadata.executionSymbols,
    ["ETHUSDT"],
    "An explicit execution-symbol list must override the configured-pair fallback",
  )
  assert.deepEqual(
    metadata.marketDataSources,
    { ETHUSDT: "explicit-source" },
    "Explicit market-data source metadata must not be recomputed",
  )
  assert.deepEqual(
    metadata.marketDataProviderTypes,
    { ETHUSDT: "explicit-type" },
    "Explicit provider-type metadata must not be recomputed",
  )
  assert.equal(
    metadata.marketDataProviderInstanceId,
    "explicit-provider",
    "An explicit aggregate provider identity must be preserved",
  )
})
