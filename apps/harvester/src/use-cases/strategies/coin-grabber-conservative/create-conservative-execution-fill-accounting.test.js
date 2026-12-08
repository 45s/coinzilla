import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  Asset,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { createConservativeExecutionFillAccounting } from "./create-conservative-execution-fill-accounting.js"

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

function createFill({ tradeId, side, quantity, quoteQuantity }) {
  return new Fill({
    tradeId,
    brokerOrderId: `${side.toLowerCase()}-order`,
    market,
    side,
    price: new Money({
      amount: "99.95",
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
    commissions: [],
    commissionStatus: "COMPLETE",
    executedAt: 1,
  })
}

function createAccounting() {
  const state = {
    processedFillIdsByOrder: new Map(),
    processedFillsByOrder: new Map(),
    buyExecutionTotals: new Map(),
    sellExecutionTotals: new Map(),
  }
  return {
    accounting: createConservativeExecutionFillAccounting({ state }),
    state,
  }
}

nodeTest("deduplicates BUY fills before accumulating exact base and quote quantities", () => {
  const { accounting, state } = createAccounting()
  const fill = createFill({
    tradeId: "buy-fill-1",
    side: "BUY",
    quantity: "0.4",
    quoteQuantity: "39.98",
  })
  const order = {
    brokerOrderId: "buy-order",
    executedQuantity: { amount: "0.4" },
    originalQuantity: { amount: "0.4" },
  }
  accounting.recordBuyExecutionFill({ fill })
  accounting.recordBuyExecutionFill({ fill })
  assert.equal(accounting.getReconciledBuyExecutionPrice({ order }), "99.95")
  assert.equal(state.processedFillsByOrder.get("buy-order").size, 1)
  assert.equal(state.buyExecutionTotals.get("buy-order").quantity, "0.4")
  assert.equal(state.buyExecutionTotals.get("buy-order").quoteQuantity, "39.98")
})

nodeTest("reconciles SELL execution totals against the exact completed order quantity", () => {
  const { accounting, state } = createAccounting()
  const fill = createFill({
    tradeId: "sell-fill-1",
    side: "SELL",
    quantity: "0.6",
    quoteQuantity: "59.97",
  })
  const order = {
    brokerOrderId: "sell-order",
    executedQuantity: { amount: "0.6" },
    originalQuantity: { amount: "0.6" },
  }
  accounting.recordSellExecutionFill({ fill })
  assert.doesNotThrow(() => accounting.assertReconciledSellExecution({ order }))
  assert.equal(state.sellExecutionTotals.get("sell-order").quantity, "0.6")
})

nodeTest("rejects completed execution accounting when fills do not cover the canonical order quantity", () => {
  const { accounting } = createAccounting()
  const fill = createFill({
    tradeId: "partial-buy-fill",
    side: "BUY",
    quantity: "0.4",
    quoteQuantity: "39.98",
  })
  accounting.recordBuyExecutionFill({ fill })
  assert.throws(
    () => accounting.getReconciledBuyExecutionPrice({
      order: {
        brokerOrderId: "buy-order",
        executedQuantity: { amount: "0.6" },
        originalQuantity: { amount: "0.6" },
      },
    }),
    /does not reconcile/,
  )
})
