import assert from "node:assert/strict"
import test from "node:test"
import { resolveBrokerMarketUniverse } from "./resolve-broker-market-universe.js"

function createMarket(symbol) {
  return {
    symbol,
    id: `binance:${symbol}`,
  }
}

test("resolves all broker-listed markets in deterministic order without strategy filtering", async () => {
  const markets = [createMarket("ETHUSDT"), createMarket("BTCUSDT")]
  const universe = await resolveBrokerMarketUniverse({
    broker: {
      executionSymbols: ["DOGEUSDT"],
      getExchangeMarkets: async () => ({
        ok: true,
        data: markets,
      }),
    },
  })

  assert.deepEqual(universe.symbols, ["BTCUSDT", "ETHUSDT"])
  assert.deepEqual(universe.getMarketMetadata({ symbol: "BTCUSDT" }), { market: markets[1] })
  assert.equal(universe.getMarketMetadata({ symbol: "DOGEUSDT" }), undefined)
})

test("rejects empty, malformed and duplicate broker market catalogs", async () => {
  for (const markets of [
    [],
    [{ id: "missing-symbol" }],
    [createMarket("BTCUSDT"), createMarket("BTCUSDT")],
    [createMarket(" BTCUSDT ")],
  ]) {
    await assert.rejects(
      resolveBrokerMarketUniverse({
        broker: {
          getExchangeMarkets: async () => ({
            ok: true,
            data: markets,
          }),
        },
      }),
      (error) => error.name === "AccountHistorySynchronizationError"
        && error.code === "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_INVALID",
    )
  }
})

test("preserves broker market catalog failures as the synchronization error cause", async () => {
  const providerError = new Error("catalog transport unavailable")
  await assert.rejects(
    resolveBrokerMarketUniverse({
      broker: {
        getExchangeMarkets: async () => ({
          ok: false,
          errors: [providerError],
        }),
      },
    }),
    (error) => error.name === "AccountHistorySynchronizationError"
      && error.code === "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE"
      && error.cause === providerError,
  )
})

test("rejects a broker without market catalog support", async () => {
  await assert.rejects(
    resolveBrokerMarketUniverse({
      broker: {},
    }),
    (error) => error.code === "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE",
  )
})

test("preserves thrown broker catalog errors", async () => {
  const providerError = new Error("catalog request threw")
  await assert.rejects(
    resolveBrokerMarketUniverse({
      broker: {
        getExchangeMarkets: async () => {
          throw providerError
        },
      },
    }),
    (error) => error.code === "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE"
      && error.cause === providerError,
  )
})

test("aggregates multiple broker catalog errors without losing their causes", async () => {
  const errors = [new Error("first"), new Error("second")]
  await assert.rejects(
    resolveBrokerMarketUniverse({
      broker: {
        getExchangeMarkets: async () => ({
          ok: false,
          errors,
        }),
      },
    }),
    (error) => error.cause instanceof AggregateError
      && error.cause.errors.length === 2
      && error.cause.errors[0] === errors[0]
      && error.cause.errors[1] === errors[1],
  )
})

test("rejects malformed catalog responses and empty symbols", async () => {
  await assert.rejects(
    resolveBrokerMarketUniverse({
      broker: {
        getExchangeMarkets: async () => null,
      },
    }),
    (error) => error.code === "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE",
  )
  await assert.rejects(
    resolveBrokerMarketUniverse({
      broker: {
        getExchangeMarkets: async () => ({
          ok: true,
          data: [createMarket("")],
        }),
      },
    }),
    (error) => error.code === "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_INVALID",
  )
})


test("keeps each provider account's broker market catalog isolated", async () => {
  const accountOneMarkets = [createMarket("BTCUSDT"), createMarket("ETHUSDT")]
  const accountTwoMarkets = [createMarket("LINKUSDT")]
  const [accountOne, accountTwo] = await Promise.all([
    resolveBrokerMarketUniverse({
      broker: {
        getExchangeMarkets: async () => ({
          ok: true,
          data: accountOneMarkets,
        }),
      },
    }),
    resolveBrokerMarketUniverse({
      broker: {
        getExchangeMarkets: async () => ({
          ok: true,
          data: accountTwoMarkets,
        }),
      },
    }),
  ])

  assert.deepEqual(accountOne.symbols, ["BTCUSDT", "ETHUSDT"])
  assert.deepEqual(accountTwo.symbols, ["LINKUSDT"])
})
