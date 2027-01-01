import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { synchronizeConfiguredMarketSpecifications } from "./synchronize-configured-market-specifications.js"

function createDefaultTradingRules() {
  return {
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: { amount: "0.01" },
      },
      {
        type: "MIN_PRICE",
        status: "SUPPORTED",
        value: { amount: "0.0001" },
      },
      {
        type: "MAX_PRICE",
        status: "SUPPORTED",
        value: { amount: "100000" },
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: { amount: "0.001" },
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: { amount: "0.001" },
      },
      {
        type: "MAX_QUANTITY",
        status: "SUPPORTED",
        value: { amount: "100000" },
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: { amount: "5" },
      },
      {
        type: "MAX_NOTIONAL",
        status: "SUPPORTED",
        value: { amount: "1000000" },
      },
    ],
  }
}

function createDefaultMarketIdentity({ symbol }) {
  return {
    symbol,
    baseAsset: { code: "LINK" },
    quoteAsset: { code: "FDUSD" },
  }
}

function createDefaultUnvalidatedConstraints() {
  return [{
    type: "UNMAPPED_FILTER",
    scope: "MARKET",
    sourceFilterType: "UNKNOWN_FILTER",
  }]
}

function createDefaultMarketMetadata({ symbol }) {
  return {
    market: createDefaultMarketIdentity({ symbol }),
    supportedOrderTypes: ["LIMIT", "LIMIT_MAKER"],
    unvalidatedConstraints: createDefaultUnvalidatedConstraints(),
    tradingRules: createDefaultTradingRules(),
  }
}
function createAdapter({ calls, getSymbolFilters, disconnectError }) {
  return {
    async connect() {
      calls.connected += 1
    },
    async disconnect() {
      calls.disconnected += 1
      if (disconnectError) {
        throw disconnectError
      }
    },
    async getSymbolFilters({ symbol }) {
      calls.requested.push(symbol)
      if (getSymbolFilters) {
        return getSymbolFilters({ symbol })
      }
      return {
        ok: true,
        data: createDefaultMarketMetadata({ symbol }),
      }
    },
  }
}

function createAppConfig() {
  return {
    brokers: {
      instances: [
        {
          providerInstanceId: "metadata-provider",
          providerType: "test-broker",
          accountId: "metadata-account",
          environment: "testnet",
          credentials: {
            apiKeyEnv: "TEST_API_KEY",
            apiSecretEnv: "TEST_API_SECRET",
          },
        },
      ],
    },
    strategies: {
      strategy: {
        pairs: {
          LINKUSDT: {},
          LINKFDUSD: {},
        },
      },
    },
  }
}

function createTestEnvironment() {
  return {
    TEST_API_KEY: "test-key",
    TEST_API_SECRET: "test-secret",
  }
}
async function createFixture({ getSymbolFilters, disconnectError } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-market-specifications-"))
  const specificationPath = path.join(directory, "token-specification.json")
  await writeFile(
    specificationPath,
    JSON.stringify({
      LINK: {
        baseAsset: "LINK",
        markets: {
          LINKUSDT: {
            quoteAsset: "USDT",
            pricePrecision: 3,
            quantityPrecision: 2,
          },
        },
      },
    }, null, 2),
  )
  const calls = {
    connected: 0,
    disconnected: 0,
    requested: [],
  }
  const adapter = createAdapter({
    calls,
    getSymbolFilters,
    disconnectError,
  })
  return {
    directory,
    specificationPath,
    calls,
    adapter,
    appConfig: createAppConfig(),
    env: createTestEnvironment(),
    adapterFactories: {
      "test-broker": () => adapter,
    },
  }
}
function assertPersistedMarketMetadata({ registry, calls }) {
  assert.deepEqual(
    registry.LINK.markets.LINKUSDT,
    {
      quoteAsset: "USDT",
      pricePrecision: 3,
      quantityPrecision: 2,
    },
    "Existing market precision must remain unchanged.",
  )
  const market = registry.LINK.markets.LINKFDUSD
  assert.equal(market.quoteAsset, "FDUSD", "The synchronized market must retain its quote asset.")
  assert.equal(market.pricePrecision, 2, "Missing market price precision must use the broker increment.")
  assert.equal(market.quantityPrecision, 3, "Missing market quantity precision must use the broker increment.")
  assert.equal(market.tradingRules.length, 8, "The canonical specification must persist all eight trading constraints.")
  assert.equal(market.tradingRules.find((rule) => rule.type === "PRICE_INCREMENT").value, "0.01")
  assert.equal(market.tradingRules.find((rule) => rule.type === "QUANTITY_INCREMENT").value, "0.001")
  assert.equal(market.tradingRules.find((rule) => rule.type === "MIN_NOTIONAL").value, "5")
  assert.equal(market.tradingRules.find((rule) => rule.type === "MAX_NOTIONAL").value, "1000000")
  assert.deepEqual(market.supportedOrderTypes, ["LIMIT", "LIMIT_MAKER"])
  assert.deepEqual(market.unvalidatedConstraints, [{
    type: "UNMAPPED_FILTER",
    scope: "MARKET",
    sourceFilterType: "UNKNOWN_FILTER",
  }])
  assert.equal(calls.connected, 1)
  assert.equal(calls.disconnected, 1)
  assert.deepEqual(calls.requested, ["LINKFDUSD"])
}

async function assertSynchronizationFailure({ fixture, expected, logger }) {
  const before = await readFile(fixture.specificationPath, "utf8")
  try {
    await assert.rejects(
      synchronizeConfiguredMarketSpecifications({
        appConfig: fixture.appConfig,
        env: fixture.env,
        adapterFactories: fixture.adapterFactories,
        missingSymbols: ["LINKFDUSD"],
        specificationPath: fixture.specificationPath,
        logger,
      }),
      expected,
    )
    assert.equal(await readFile(fixture.specificationPath, "utf8"), before)
  } finally {
    await rm(fixture.directory, {
      recursive: true,
      force: true,
    })
  }
}

function createMetadataFixture({ mutate }) {
  return async ({ symbol }) => {
    const data = createDefaultMarketMetadata({ symbol })
    mutate(data)
    return {
      ok: true,
      data,
    }
  }
}
test("startup synchronization adds missing markets and preserves existing operator metadata", async (t) => {
  const fixture = await createFixture()
  t.after(() => rm(fixture.directory, {
    recursive: true,
    force: true,
  }))
  await synchronizeConfiguredMarketSpecifications({
    appConfig: fixture.appConfig,
    env: fixture.env,
    adapterFactories: fixture.adapterFactories,
    missingSymbols: ["LINKFDUSD"],
    specificationPath: fixture.specificationPath,
  })
  const registry = JSON.parse(await readFile(fixture.specificationPath, "utf8"))
  assertPersistedMarketMetadata({
    registry,
    calls: fixture.calls,
  })
})

test("rejects incomplete canonical trading rules before writing market precision", async (t) => {
  const fixture = await createFixture({
    getSymbolFilters: async ({ symbol }) => ({
      ok: true,
      data: {
        market: {
          symbol,
          baseAsset: { code: "LINK" },
          quoteAsset: { code: "FDUSD" },
        },
        supportedOrderTypes: ["LIMIT"],
        unvalidatedConstraints: [],
        tradingRules: {
          constraints: [
            {
              type: "PRICE_INCREMENT",
              status: "SUPPORTED",
              value: { amount: "0.01" },
            },
            {
              type: "QUANTITY_INCREMENT",
              status: "SUPPORTED",
              value: { amount: "0.001" },
            },
          ],
        },
      },
    }),
  })
  t.after(() => rm(fixture.directory, {
    recursive: true,
    force: true,
  }))
  const before = await readFile(fixture.specificationPath, "utf8")
  await assert.rejects(
    synchronizeConfiguredMarketSpecifications({
      appConfig: fixture.appConfig,
      env: fixture.env,
      adapterFactories: fixture.adapterFactories,
      missingSymbols: ["LINKFDUSD"],
      specificationPath: fixture.specificationPath,
    }),
    /must contain all eight canonical trading constraints/,
    "Incomplete exchange constraints must not be persisted as a market specification.",
  )
  assert.equal(
    await readFile(fixture.specificationPath, "utf8"),
    before,
    "Invalid canonical rules must leave the registry unchanged.",
  )
  assert.equal(fixture.calls.disconnected, 1, "The broker must be disconnected after invalid metadata.")
})

test("startup synchronization fails closed and leaves the registry unchanged when broker metadata is unavailable", async (t) => {
  const fixture = await createFixture({
    getSymbolFilters: async () => ({
      ok: false,
      errors: [new Error("exchange unavailable")],
    }),
  })
  t.after(() => rm(fixture.directory, {
    recursive: true,
    force: true,
  }))
  const before = await readFile(fixture.specificationPath, "utf8")
  await assert.rejects(
    synchronizeConfiguredMarketSpecifications({
      appConfig: fixture.appConfig,
      env: fixture.env,
      adapterFactories: fixture.adapterFactories,
      missingSymbols: ["LINKFDUSD"],
      specificationPath: fixture.specificationPath,
    }),
    /Unable to synchronize market metadata for LINKFDUSD: exchange unavailable/,
  )
  assert.equal(
    await readFile(fixture.specificationPath, "utf8"),
    before,
    "A failed broker read must not modify the registry.",
  )
  assert.equal(fixture.calls.disconnected, 1, "The broker must be disconnected after a failed metadata read.")
})

test("rejects malformed and unsupported broker market metadata", async () => {
  const cases = [
    {
      mutate: (data) => { data.tradingRules.constraints[1].type = "PRICE_INCREMENT" },
      expected: /unknown or duplicate trading constraint/,
    },
    {
      mutate: (data) => { delete data.tradingRules.constraints[0].value },
      expected: /Supported PRICE_INCREMENT for LINKFDUSD must contain an exact decimal amount/,
    },
    {
      mutate: (data) => { data.tradingRules.constraints[1].status = "UNSUPPORTED" },
      expected: /Unsupported MIN_PRICE for LINKFDUSD must not contain a value/,
    },
    {
      mutate: (data) => {
        data.tradingRules.constraints[0].status = "UNSUPPORTED"
        delete data.tradingRules.constraints[0].value
      },
      expected: /missing supported PRICE_INCREMENT/,
    },
    {
      mutate: (data) => { data.market.symbol = "WRONG" },
      expected: /incomplete or mismatched market identity/,
    },
    {
      mutate: (data) => { data.supportedOrderTypes = [] },
      expected: /missing supported order types or constraint diagnostics/,
    },
  ]
  for (const item of cases) {
    const fixture = await createFixture({
      getSymbolFilters: createMetadataFixture(item),
    })
    await assertSynchronizationFailure({
      fixture,
      expected: item.expected,
    })
  }
})

test("returns without broker initialization when no markets are missing", async () => {
  await synchronizeConfiguredMarketSpecifications({
    missingSymbols: [],
  })
})

test("uses the legacy Binance provider when explicit broker instances are absent", async (t) => {
  const fixture = await createFixture()
  t.after(() => rm(fixture.directory, {
    recursive: true,
    force: true,
  }))
  delete fixture.appConfig.brokers
  fixture.env.TRADING_MODE = "testnet"
  fixture.env.BINANCE_API_KEY = "legacy-test-key"
  fixture.env.BINANCE_API_SECRET_KEY = "legacy-test-secret"
  fixture.adapterFactories = {
    binance: () => fixture.adapter,
  }

  await synchronizeConfiguredMarketSpecifications({
    appConfig: fixture.appConfig,
    env: fixture.env,
    adapterFactories: fixture.adapterFactories,
    missingSymbols: ["LINKFDUSD"],
    specificationPath: fixture.specificationPath,
  })

  const registry = JSON.parse(await readFile(fixture.specificationPath, "utf8"))
  assert.equal(
    registry.LINK.markets.LINKFDUSD.pricePrecision,
    2,
    "Legacy Binance metadata must persist the exact price-increment precision.",
  )
  assert.equal(
    registry.LINK.markets.LINKFDUSD.quantityPrecision,
    3,
    "Legacy Binance metadata must persist the exact quantity-increment precision.",
  )
  assert.equal(fixture.calls.connected, 1, "The legacy Binance adapter must connect exactly once.")
  assert.equal(fixture.calls.disconnected, 1, "The legacy Binance adapter must be disconnected after synchronization.")
  assert.deepEqual(
    fixture.calls.requested,
    ["LINKFDUSD"],
    "Only the missing configured market may be requested from the legacy adapter.",
  )
})

test("rejects an explicitly empty provider-instance configuration", async () => {
  const fixture = await createFixture()
  fixture.appConfig.brokers.instances = []
  await assertSynchronizationFailure({
    fixture,
    expected: /brokers\.instances must be a non-empty array/,
  })
})

test("rejects configured broker adapters without the market metadata contract", async () => {
  const fixture = await createFixture()
  fixture.adapterFactories["test-broker"] = () => ({
    async connect() {},
    async disconnect() {},
  })
  await assertSynchronizationFailure({
    fixture,
    expected: /does not support read-only market metadata synchronization/,
  })
})

test("rejects conflicting canonical market metadata from configured brokers", async () => {
  const fixture = await createFixture()
  const secondCalls = {
    connected: 0,
    disconnected: 0,
    requested: [],
  }
  const secondAdapter = createAdapter({
    calls: secondCalls,
    getSymbolFilters: async ({ symbol }) => {
      const data = createDefaultMarketMetadata({ symbol })
      data.supportedOrderTypes = ["MARKET"]
      return {
        ok: true,
        data,
      }
    },
  })
  const secondProvider = {
    ...fixture.appConfig.brokers.instances[0],
    providerInstanceId: "metadata-provider-2",
    accountId: "metadata-account-2",
    credentials: {
      apiKeyEnv: "TEST_API_KEY_2",
      apiSecretEnv: "TEST_API_SECRET_2",
    },
  }
  fixture.env.TEST_API_KEY_2 = "second-test-key"
  fixture.env.TEST_API_SECRET_2 = "second-test-secret"
  fixture.appConfig.brokers.instances.push(secondProvider)
  let adapterIndex = 0
  fixture.adapterFactories["test-broker"] = () => {
    const adapters = [fixture.adapter, secondAdapter]
    const adapter = adapters[adapterIndex]
    adapterIndex += 1
    return adapter
  }
  await assertSynchronizationFailure({
    fixture,
    expected: /conflicting market metadata/,
  })
  assert.equal(secondCalls.disconnected, 1)
})

test("reports cleanup failure after successful metadata synchronization", async () => {
  const fixture = await createFixture({
    disconnectError: new Error("disconnect failed"),
  })
  await assert.rejects(
    synchronizeConfiguredMarketSpecifications({
      appConfig: fixture.appConfig,
      env: fixture.env,
      adapterFactories: fixture.adapterFactories,
      missingSymbols: ["LINKFDUSD"],
      specificationPath: fixture.specificationPath,
      logger: {
        error() {
          throw new Error("logger failed")
        },
      },
    }),
    /Unable to close broker adapters after market metadata synchronization/,
  )
  await rm(fixture.directory, {
    recursive: true,
    force: true,
  })
})

test("preserves metadata failure when broker cleanup also fails", async () => {
  const fixture = await createFixture({
    disconnectError: new Error("disconnect failed"),
    getSymbolFilters: async () => ({
      ok: false,
      errors: [new Error("exchange unavailable")],
    }),
  })
  await assert.rejects(
    synchronizeConfiguredMarketSpecifications({
      appConfig: fixture.appConfig,
      env: fixture.env,
      adapterFactories: fixture.adapterFactories,
      missingSymbols: ["LINKFDUSD"],
      specificationPath: fixture.specificationPath,
    }),
    /Market metadata synchronization failed and broker cleanup was incomplete/,
  )
  await rm(fixture.directory, {
    recursive: true,
    force: true,
  })
})