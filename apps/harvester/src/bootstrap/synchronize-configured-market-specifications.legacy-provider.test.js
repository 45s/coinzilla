import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { synchronizeConfiguredMarketSpecifications } from "./synchronize-configured-market-specifications.js"

test("uses the legacy Binance broker fallback when appConfig has no brokers section", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-legacy-market-sync-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const specificationPath = path.join(directory, "token-specification.json")
  await writeFile(specificationPath, JSON.stringify({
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
  }), "utf8")

  const calls = { connected: 0, disconnected: 0, requested: [] }
  const adapter = {
    async connect() { calls.connected += 1 },
    async disconnect() { calls.disconnected += 1 },
    async getSymbolFilters({ symbol }) {
      calls.requested.push(symbol)
      return {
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
              ["PRICE_INCREMENT", "0.01"],
              ["MIN_PRICE", "0.0001"],
              ["MAX_PRICE", "100000"],
              ["QUANTITY_INCREMENT", "0.001"],
              ["MIN_QUANTITY", "0.001"],
              ["MAX_QUANTITY", "100000"],
              ["MIN_NOTIONAL", "5"],
              ["MAX_NOTIONAL", "1000000"],
            ].map(([type, amount]) => ({
              type,
              status: "SUPPORTED",
              value: { amount },
            })),
          },
        },
      }
    },
  }

  await synchronizeConfiguredMarketSpecifications({
    appConfig: { strategies: {} },
    env: {
      TRADING_MODE: "testnet",
      BINANCE_API_KEY: "test-key",
      BINANCE_API_SECRET_KEY: "test-secret",
    },
    adapterFactories: {
      binance: () => adapter,
    },
    missingSymbols: ["LINKFDUSD"],
    specificationPath,
  })

  const registry = JSON.parse(await readFile(specificationPath, "utf8"))
  assert.equal(registry.LINK.markets.LINKUSDT.pricePrecision, 3,
    "Existing operator-maintained market precision must remain unchanged.")
  assert.equal(registry.LINK.markets.LINKFDUSD.pricePrecision, 2,
    "Missing market metadata must be fetched through the legacy Binance adapter.")
  assert.equal(registry.LINK.markets.LINKFDUSD.quantityPrecision, 3,
    "Quantity precision must be derived from the exact broker increment.")
  assert.deepEqual(calls, {
    connected: 1,
    disconnected: 1,
    requested: ["LINKFDUSD"],
  }, "The fallback broker must be connected, queried once, and disconnected.")
})
