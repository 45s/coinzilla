import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { assertTerminalRecoverySellOrder } from "./assert-terminal-recovery-sell-order.js"

const baseAsset = new Asset({
  id: "doge",
  code: "DOGE",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

function makeSellOrder({
  side = "SELL",
  status = "FILLED",
  executedQuantity = "1",
  orderMarket = market,
} = {}) {
  return new CanonicalOrder({
    clientOrderId: "client-recovery-sell",
    brokerOrderId: "broker-recovery-sell",
    market: orderMarket,
    side,
    type: "LIMIT",
    limitPrice: new Money({
      amount: "0.1",
      asset: orderMarket.quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: orderMarket.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: orderMarket.baseAsset,
    }),
    status,
  })
}

nodeTest("accepts only a broker-acknowledged, fully filled canonical SELL for the expected market", () => {
  const sellOrder = makeSellOrder()
  assert.equal(
    assertTerminalRecoverySellOrder({
      sellOrder,
      marketId: market.id,
    }),
    sellOrder,
  )
})

nodeTest("rejects non-canonical recovery SELL orders", () => {
  assert.throws(
    () => assertTerminalRecoverySellOrder({
      sellOrder: {
        side: "SELL",
        status: "FILLED",
      },
    }),
    /canonical SELL order/,
  )
})

nodeTest("rejects BUY orders as recovery-cycle completion", () => {
  assert.throws(
    () => assertTerminalRecoverySellOrder({ sellOrder: makeSellOrder({ side: "BUY" }) }),
    /SELL order/,
  )
})

nodeTest("rejects cancelled or partially executed SELL orders", () => {
  assert.throws(
    () => assertTerminalRecoverySellOrder({
      sellOrder: makeSellOrder({
        status: "CANCELED",
        executedQuantity: "0.5",
      }),
    }),
    /terminal fully filled SELL order/,
  )
})

nodeTest("rejects a terminal SELL belonging to another market", () => {
  const otherMarket = new Market({
    venue: "binance",
    symbol: "BTCUSDT",
    baseAsset: new Asset({
      id: "btc",
      code: "BTC",
    }),
    quoteAsset,
  })
  assert.throws(
    () => assertTerminalRecoverySellOrder({
      sellOrder: makeSellOrder({ orderMarket: otherMarket }),
      marketId: market.id,
    }),
    /different market/,
  )
})
