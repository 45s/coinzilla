import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { matchesOwnedBuyExecutionIdentity } from "./create-owned-buy-cancellation-fill-reconciliation.js"

const baseAsset = new Asset({
  id: "ada",
  code: "ADA",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset,
  quoteAsset,
})

function createFill({ clientOrderId = "buy-1", brokerOrderId = "broker-1", side = "BUY" } = {}) {
  return new Fill({
    tradeId: "trade-1",
    clientOrderId,
    brokerOrderId,
    market,
    side,
    price: new Money({
      amount: "1",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "0.1",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "0.1",
      asset: quoteAsset,
    }),
    executedAt: 1,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

test("matches BUY fill identity against the canonical owned order", () => {
  const order = {
    clientOrderId: "buy-1",
    brokerOrderId: "broker-1",
    market,
    side: "BUY",
  }
  assert.equal(matchesOwnedBuyExecutionIdentity({
    fill: createFill(),
    order,
  }), true)
  assert.equal(matchesOwnedBuyExecutionIdentity({
    fill: createFill({ brokerOrderId: "different-broker-order" }),
    order,
  }), false)
  assert.equal(matchesOwnedBuyExecutionIdentity({
    fill: createFill({ clientOrderId: "different-client-order" }),
    order,
  }), false)
  assert.equal(matchesOwnedBuyExecutionIdentity({
    fill: createFill({ side: "SELL" }),
    order,
  }), false)
})
