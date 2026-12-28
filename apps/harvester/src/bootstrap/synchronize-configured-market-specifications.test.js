import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { synchronizeConfiguredMarketSpecifications } from "./synchronize-configured-market-specifications.js"

function createDefaultMarketMetadata({ symbol }) {
  return {
    market: {
      symbol,
      baseAsset: { code: "LINK" },
      quoteAsset: { code: "FDUSD" },
    },
    supportedOrderTypes: ["LIMIT", "LIMIT_MAKER"],
    unvalidatedConstraints: [],
    tradingRules: {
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
    },
  }
}

function createAdapter({ calls, getSymbolFilters }) {
  return {
    async connect() {
      calls.connected += 1
    },
    async disconnect() {
      calls.disconnected += 1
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
async function createFixture({ getSymbolFilters } = {}) {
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
  })
  return {
    directory,
    specificationPath,
    calls,
    appConfig: createAppConfig(),
    env: createTestEnvironment(),
    adapterFactories: {
      "test-broker": () => adapter,
    },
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
  assert.equal(
    market.tradingRules.find((rule) => rule.type === "PRICE_INCREMENT").value,
    "0.01",
    "The exact price increment must be persisted.",
  )
  assert.equal(
    market.tradingRules.find((rule) => rule.type === "QUANTITY_INCREMENT").value,
    "0.001",
    "The exact quantity increment must be persisted.",
  )
  assert.equal(
    market.tradingRules.find((rule) => rule.type === "MIN_NOTIONAL").value,
    "5",
    "The minimum notional must be persisted.",
  )
  assert.equal(
    market.tradingRules.find((rule) => rule.type === "MAX_NOTIONAL").value,
    "1000000",
    "The maximum notional must be persisted when supported.",
  )
  assert.deepEqual(
    market.supportedOrderTypes,
    ["LIMIT", "LIMIT_MAKER"],
    "Supported order types must be persisted.",
  )
  assert.deepEqual(
    market.unvalidatedConstraints,
    [],
    "Unvalidated constraint diagnostics must be persisted.",
  )
  assert.equal(fixture.calls.connected, 1, "The configured broker must be connected for metadata reads.")
  assert.equal(fixture.calls.disconnected, 1, "The configured broker must be disconnected after metadata reads.")
  assert.deepEqual(fixture.calls.requested, ["LINKFDUSD"], "Only missing markets must be requested.")
})

test("rejects incomplete canonical trading rules before writing market precision", async () => {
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
  try {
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
  } finally {
    await rm(fixture.directory, {
      recursive: true,
      force: true,
    })
  }
})

test("startup synchronization fails closed and leaves the registry unchanged when broker metadata is unavailable", async (t) => {
  const fixture = await createFixture({
    getSymbolFilters: async () => ({
      ok: false,
      errors: [new Error("exchange unavailable")],
    }),
  })
  t.after(() => rm(fixture.directory, { recursive: true, force: true }))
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
