import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Commission, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { getExchangeAccountPositions } from "./get-exchange-account-positions.js"

const baseAsset = new Asset({
  id: "asset:BTC",
  code: "BTC",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset,
  quoteAsset,
})

function makeFill({
  tradeId = "1",
  side = "BUY",
  quantity = "2",
  quoteQuantity = "200",
  price = "100",
  commissions = [],
  executedAt = 100,
  providerType,
  providerInstanceId,
  accountId,
} = {}) {
  return new Fill({
    tradeId,
    brokerOrderId: `order-${tradeId}`,
    ...(providerType === undefined ? {} : { providerType }),
    ...(providerInstanceId === undefined ? {} : { providerInstanceId }),
    ...(accountId === undefined ? {} : { accountId }),
    market,
    side,
    price: new Money({
      amount: price,
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: quoteAsset,
    }),
    executedAt,
    commissions,
    commissionStatus: "COMPLETE",
  })
}

function createAccount({
  fills = [makeFill()],
  price = "125",
  getFills,
  symbols = ["BTCUSDT"],
  getMarketMetadata,
} = {}) {
  const calls = []
  return {
    account: {
      providerIdentity: {
        providerType: "binance",
        providerInstanceId: "binance-testnet",
        accountId: "primary",
      },
      providerInstanceId: "binance-testnet",
      providerType: "binance",
      accountId: "primary",
      environment: "testnet",
      symbols,
      getMarketMetadata: getMarketMetadata ?? (({ symbol }) => symbol === "BTCUSDT" ? { market } : undefined),
      broker: {
        getFills: async (query) => {
          calls.push(query)
          if (getFills) {
        return getFills(query)
      }
      return {
        ok: true,
        data: fills,
      }
        },
        getPrices: async ({ symbol }) => ({
        ok: true,
        data: {
          symbol,
          price,
        },
      }),
      },
    },
    calls,
  }
}

test("calculates Binance positions from paginated execution history and current prices", async () => {
  const fixture = createAccount()
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(result.status, "available")
  assert.equal(result.positions.length, 1)
  assert.equal(result.positions[0].symbol, "BTCUSDT")
  assert.equal(result.positions[0].positionStatus, "open")
  assert.equal(result.positions[0].quantity, "2")
  assert.equal(result.positions[0].averagePrice, "100")
  assert.equal(result.positions[0].invested, "200")
  assert.equal(result.positions[0].currentPrice, "125")
  assert.equal(result.positions[0].unrealizedProfitLoss, "50")
  assert.equal(result.positions[0].unrealizedProfitLossPercent, "25")
  assert.equal(result.marketHistoryPagesComplete, true)
  assert.equal(result.marketUniverseComplete, false)
  assert.equal(result.complete, false)
  assert.deepEqual(fixture.calls, [{
    symbol: "BTCUSDT",
    limit: 1000,
    startTime: 0,
  }])
})

test("uses fee-aware partial-fill accounting and preserves exact decimal values", async () => {
  const fee = new Money({
    amount: "0.1",
    asset: quoteAsset,
  })
  const fixture = createAccount({
    fills: [
      makeFill({
        tradeId: "1",
        quantity: "0.1",
        quoteQuantity: "0.3",
        commissions: [new Commission({ amount: fee })],
      }),
      makeFill({
        tradeId: "2",
        quantity: "0.2",
        quoteQuantity: "0.8",
      }),
    ],
    price: "4",
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(result.status, "available")
  assert.equal(result.positions[0].quantity, "0.3")
  assert.equal(result.positions[0].invested, "1.2")
  assert.equal(result.positions[0].averagePrice, "4")
  assert.equal(result.positions[0].unrealizedProfitLoss, "0")
  assert.deepEqual(result.positions[0].fees, [{
    assetCode: "USDT",
    amount: "0.1",
  }])
})

test("reports unavailable accounting instead of inventing cost basis when history is invalid", async () => {
  const fixture = createAccount({
    fills: [makeFill({
      side: "SELL",
      quantity: "1",
      quoteQuantity: "120",
    })],
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(result.status, "unavailable")
  assert.equal(result.positions[0].accountingStatus, "unavailable")
  assert.equal(result.positions[0].errorCode, "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY")
})

test("reports current-price failure without fabricating market valuation", async () => {
  const fixture = createAccount()
  fixture.account.broker.getPrices = async () => ({
    ok: false,
    errors: [new Error("price unavailable")],
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(result.status, "available")
  assert.equal(result.positions[0].invested, "200")
  assert.equal(result.positions[0].currentPrice, null)
  assert.equal(result.positions[0].unrealizedProfitLoss, null)
  assert.equal(result.positions[0].valuationStatus, "unavailable")
})

test("fails closed when no execution-market catalog or broker history reader exists", async () => {
  const result = await getExchangeAccountPositions({
    account: {
      symbols: [],
      broker: null,
    },
    requestDelayMs: 0,
  })
  assert.equal(result.status, "unavailable")
  assert.equal(result.errorCode, "BINANCE_POSITION_HISTORY_UNAVAILABLE")
})


test("rejects broker fills that already carry conflicting account provenance", async () => {
  const fixture = createAccount({
    fills: [makeFill({
      providerType: "binance",
      providerInstanceId: "another-account",
      accountId: "primary",
    })],
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(result.status, "unavailable")
  assert.equal(result.positions[0].accountingStatus, "unavailable")
  assert.match(result.positions[0].errorCode, /LEDGER_ACCOUNTING_UNAVAILABLE/)
})


test("preserves numeric Binance API error codes as stable DTO strings", async () => {
  const fixture = createAccount({
    getFills: async () => ({
      ok: false,
      errors: [Object.assign(new Error("rate limit"), { code: -1003 })],
    }),
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(result.status, "unavailable")
  assert.equal(result.positions[0].errorCode, "-1003")
})


test("retains closed Binance markets with realized PnL and commission history", async () => {
  const fixture = createAccount({
    fills: [
      makeFill({
        tradeId: "1",
        quantity: "2",
        quoteQuantity: "200",
      }),
      makeFill({
        tradeId: "2",
        side: "SELL",
        quantity: "2",
        quoteQuantity: "240",
        price: "120",
        executedAt: 200,
      }),
    ],
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(result.status, "available")
  assert.equal(result.positions.length, 1)
  assert.equal(result.positions[0].positionStatus, "closed")
  assert.equal(result.positions[0].quantity, "0")
  assert.equal(result.positions[0].averagePrice, null)
  assert.equal(result.positions[0].invested, "0")
  assert.equal(result.positions[0].realizedProfitLoss, "40")
  assert.equal(result.positions[0].unrealizedProfitLoss, "0")
  assert.equal(result.positions[0].unrealizedProfitLossPercent, null)
})


test("rejects partially supplied broker account provenance", () => {
  assert.throws(
    () => makeFill({ providerInstanceId: "binance-testnet" }),
    {
      name: "TypeError",
      message: /Fill provider provenance requires all three stable identifiers/,
    },
    "A Fill with only part of its account identity must be rejected before it can enter canonical history.",
  )
})


test("paginates Binance trade history to the final trade ID before reporting market coverage", async () => {
  let tradeIndex = 0
  const firstPage = Array.from({ length: 1000 }, () => {
    tradeIndex += 1
    return makeFill({
      tradeId: String(tradeIndex),
      quantity: "0.001",
      quoteQuantity: "0.1",
      executedAt: 100,
    })
  })
  const calls = []
  const fixture = createAccount({
    getFills: async (query) => {
      calls.push(query)
      return {
        ok: true,
        data: query.fromId === undefined
          ? firstPage
          : [makeFill({
            tradeId: "1001",
            quantity: "0.001",
            quoteQuantity: "0.1",
            executedAt: 101,
          })],
      }
    },
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[0].limit, 1000)
  assert.equal(calls[1].fromId, 1001)
  assert.equal(result.marketHistoryPagesComplete, true)
  assert.equal(result.marketUniverseComplete, false)
  assert.equal(result.complete, false)
  assert.equal(result.positions[0].quantity, "1.001")
  assert.equal(result.positions[0].invested, "100.1")
})


test("reports partial coverage when one configured market fails but another succeeds", async () => {
  const ethMarket = new Market({
    venue: "binance",
    symbol: "ETHUSDT",
    baseAsset: new Asset({
      id: "asset:ETH",
      code: "ETH",
    }),
    quoteAsset,
  })
  const fixture = createAccount({
    fills: [],
    symbols: ["BTCUSDT", "ETHUSDT"],
    getMarketMetadata: ({ symbol }) => {
      if (symbol === "BTCUSDT") {
        return { market }
      }
      if (symbol === "ETHUSDT") {
        return { market: ethMarket }
      }
      return undefined
    },
    getFills: async ({ symbol }) => {
      if (symbol === "BTCUSDT") {
        return {
          ok: true,
          data: [],
        }
      }
      return {
        ok: false,
        errors: [Object.assign(new Error("rate limit"), { code: -1003 })],
      }
    },
  })
  const delays = []
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 500,
    sleep: async ({ durationMs }) => delays.push(durationMs),
  })

  assert.deepEqual(delays, [500])
  assert.equal(result.status, "partially_unavailable")
  assert.deepEqual(result.marketsQueried, ["BTCUSDT", "ETHUSDT"])
  assert.equal(result.marketHistoryPagesComplete, false)
  assert.equal(result.positions.length, 1)
  assert.equal(result.positions[0].symbol, "ETHUSDT")
  assert.equal(result.positions[0].errorCode, "-1003")
})

test("reports missing canonical market metadata without inventing a position", async () => {
  const fixture = createAccount({
    symbols: ["DELISTEDUSDT"],
    getMarketMetadata: () => undefined,
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })

  assert.equal(result.status, "unavailable")
  assert.deepEqual(result.marketsQueried, [])
  assert.equal(result.marketHistoryPagesComplete, false)
  assert.equal(result.positions[0].symbol, "DELISTEDUSDT")
  assert.equal(result.positions[0].errorCode, "BINANCE_POSITION_MARKET_METADATA_UNAVAILABLE")
  assert.equal(result.positions[0].quantity, null)
})


test("applies the default delay between configured Binance markets", async () => {
  const ethMarket = new Market({
    venue: "binance",
    symbol: "ETHUSDT",
    baseAsset: new Asset({
      id: "asset:ETH",
      code: "ETH",
    }),
    quoteAsset,
  })
  const fixture = createAccount({
    fills: [],
    symbols: ["BTCUSDT", "ETHUSDT"],
    getMarketMetadata: ({ symbol }) => {
      if (symbol === "BTCUSDT") {
        return { market }
      }
      return { market: ethMarket }
    },
    getFills: async () => ({
      ok: true,
      data: [],
    }),
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 1,
  })

  assert.equal(result.status, "available")
  assert.deepEqual(result.marketsQueried, ["BTCUSDT", "ETHUSDT"])
  assert.equal(result.positions.length, 0)
})


test("reports gross bought and sold base quantities separately from remaining inventory", async () => {
  const fixture = createAccount({
    fills: [
      makeFill({
        tradeId: "1",
        side: "BUY",
        quantity: "2.5",
        quoteQuantity: "25",
        executedAt: 100,
      }),
      makeFill({
        tradeId: "2",
        side: "SELL",
        quantity: "0.75",
        quoteQuantity: "9",
        executedAt: 200,
      }),
    ],
  })
  const result = await getExchangeAccountPositions({
    account: fixture.account,
    requestDelayMs: 0,
  })
  const [position] = result.positions

  assert.equal(position.totalBoughtQuantity, "2.5", "Bought quantity must sum gross BUY execution quantities.")
  assert.equal(position.totalSoldQuantity, "0.75", "Sold quantity must sum gross SELL execution quantities.")
  assert.equal(position.quantity, "1.75", "Open inventory must remain a separate net quantity after fills.")
})
