import assert from "node:assert/strict"
import test from "node:test"

import { Broker } from "../../../index.js"
import { Market } from "@coinzilla/entities"

function createFuturesResponse({ data }) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      code: 0,
      data,
    }),
  }
}

const credentials = {
  apiKey: "bitunix-futures-market-test-key",
  apiSecret: "bitunix-futures-market-test-secret",
}

test("Bitunix Futures market catalog returns only open API-tradable USDT markets", async () => {
  const broker = new Broker({
    provider: "bitunix-futures",
    ...credentials,
    tradingMode: "live",
  })
  const requests = []
  broker.restClient = {
    request: async (request) => {
      requests.push(request)
      return {
        data: [
          {
            symbol: "BTCUSDT",
            base: "BTC",
            quote: "USDT",
            symbolStatus: "OPEN",
            isApiSupported: true,
          },
          {
            symbol: "ETHUSDT",
            base: "ETH",
            quote: "USDT",
            symbolStatus: "CANCEL_ONLY",
            isApiSupported: true,
          },
          {
            symbol: "XRPUSDT",
            base: "XRP",
            quote: "USDT",
            symbolStatus: "OPEN",
            isApiSupported: false,
          },
        ],
      }
    },
  }

  const result = await broker.getExchangeMarkets()

  assert.equal(result.ok, true, "a valid Futures market catalog response must produce a successful Broker result")
  assert.equal(requests.length, 1, "market discovery must use exactly one catalog request")
  assert.deepEqual(requests[0], {
    method: "GET",
    path: "/api/v1/futures/market/trading_pairs",
    authenticated: false,
  }, "public Futures market discovery must use the documented unauthenticated endpoint")
  assert.equal(result.data.length, 1, "closed-only and API-disabled contracts must not be advertised as tradable")
  assert.ok(result.data[0] instanceof Market, "Futures markets must use the shared canonical Market entity")
  assert.equal(result.data[0].id, "bitunix:BTCUSDT", "the canonical market identity must preserve the Bitunix symbol")
  assert.equal(result.data[0].baseAsset.code, "BTC", "the base asset must be mapped from the documented pair metadata")
  assert.equal(result.data[0].quoteAsset.code, "USDT", "the quote asset must be mapped from the documented pair metadata")
})

test("Broker-created Futures provider sends public catalog reads through injected fetch", async () => {
  const requests = []
  const broker = new Broker({
    provider: "bitunix-futures",
    ...credentials,
    tradingMode: "live",
    providerOptions: {
      dependencies: {
        fetchFn: async (...requestArgs) => {
          const [url, options] = requestArgs
          requests.push({
            url,
            options,
          })
          return createFuturesResponse({
            data: [{
              symbol: "BTCUSDT",
              base: "BTC",
              quote: "USDT",
              symbolStatus: "OPEN",
              isApiSupported: true,
            }],
          })
        },
      },
    },
  })

  const result = await broker.getExchangeMarkets()

  assert.equal(result.ok, true, "the configured provider must use its real REST client for public market discovery")
  assert.equal(requests.length, 1, "the market catalog must be fetched exactly once")
  assert.equal(requests[0].url, "https://fapi.bitunix.com/api/v1/futures/market/trading_pairs", "Futures catalog reads must target the official Futures REST host")
  assert.equal(requests[0].options.method, "GET", "market catalog reads must use GET")
  for (const header of ["api-key", "nonce", "timestamp", "sign"]) {
    assert.equal(Object.hasOwn(requests[0].options.headers, header), false, `public market reads must not include the private ${header} header`)
  }
})


test("Bitunix Futures market catalog preserves an exchange symbol independent of base and quote asset codes", async () => {
  const broker = new Broker({
    provider: "bitunix-futures",
    ...credentials,
    tradingMode: "live",
  })
  broker.restClient = {
    request: async () => ({
      data: [{
        symbol: "CUSTOM-FUTURES-CODE",
        base: "BTC",
        quote: "USDT",
        symbolStatus: "OPEN",
        isApiSupported: true,
      }],
    }),
  }

  const result = await broker.getExchangeMarkets()

  assert.equal(result.ok, true, "a valid explicit Futures symbol must not be reconstructed from its assets")
  assert.equal(result.data.length, 1, "the valid contract must remain in the catalog")
  assert.equal(result.data[0].symbol, "CUSTOM-FUTURES-CODE", "the exchange symbol must be preserved exactly")
  assert.equal(result.data[0].baseAsset.code, "BTC", "base asset identity must come from the explicit base field")
  assert.equal(result.data[0].quoteAsset.code, "USDT", "quote asset identity must come from the explicit quote field")
})


test("Bitunix Futures market catalog still rejects duplicate symbols and identical assets", async () => {
  const valid = {
    symbol: "BTCUSDT",
    base: "BTC",
    quote: "USDT",
    symbolStatus: "OPEN",
    isApiSupported: true,
  }
  const invalidCatalogs = [
    [{
      ...valid,
      quote: "BTC",
    }],
    [valid, {
      ...valid,
      symbolStatus: "CANCEL_ONLY",
    }],
  ]

  for (const rows of invalidCatalogs) {
    const broker = new Broker({
      provider: "bitunix-futures",
      ...credentials,
      tradingMode: "live",
    })
    broker.restClient = {
      request: async () => ({ data: rows }),
    }

    const result = await broker.getExchangeMarkets()

    assert.equal(result.ok, false, "malformed asset identity and duplicate exchange symbols must fail closed")
  }
})
