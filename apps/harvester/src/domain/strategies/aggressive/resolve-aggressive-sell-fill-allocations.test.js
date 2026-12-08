import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { resolveAggressiveSellFillAllocations } from "./resolve-aggressive-sell-fill-allocations.js"

const baseAsset = new Asset({
  id: "doge",
  code: "DOGE",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const feeAsset = new Asset({
  id: "bnb",
  code: "BNB",
})
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

function makeSellFill({
  commissions = [],
  quantity = "10",
  quoteQuantity = "2",
} = {}) {
  return new Fill({
    tradeId: "gc-sell-allocation",
    brokerOrderId: "gc-sell-order",
    market,
    side: "SELL",
    price: new Money({
      amount: "0.2",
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
    commissions,
    commissionStatus: "COMPLETE",
  })
}

test("maps a GC grid SELL Fill to its originating BUY lot using actual net execution and fee facts", () => {
  const fill = makeSellFill({
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.1",
          asset: baseAsset,
        }),
      }),
      new Commission({
        amount: new Money({
          amount: "0.2",
          asset: quoteAsset,
        }),
      }),
      new Commission({
        amount: new Money({
          amount: "0.05",
          asset: feeAsset,
        }),
        quoteValue: new Money({
          amount: "0.01",
          asset: quoteAsset,
        }),
      }),
    ],
  })

  assert.deepEqual(resolveAggressiveSellFillAllocations({
    fill,
    inventoryLotId: "gc-buy-fill-1",
  }), [{
    buyFillId: "gc-buy-fill-1",
    baseDebit: "10.1",
    netQuoteProceeds: "1.79",
  }])
})

test("returns no allocation when a GC SELL has no registered originating BUY lot", () => {
  assert.deepEqual(resolveAggressiveSellFillAllocations({
    fill: makeSellFill(),
  }), [])
})

test("rejects a GC SELL whose third-asset fee cannot be valued in quote currency", () => {
  const fill = makeSellFill({
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.05",
          asset: feeAsset,
        }),
      }),
    ],
  })

  assert.throws(() => resolveAggressiveSellFillAllocations({
    fill,
    inventoryLotId: "gc-buy-fill-1",
  }), /Third-asset commission requires reliable quote-currency valuation/)
})

test("rejects a GC SELL when quote commission exceeds actual proceeds", () => {
  const fill = makeSellFill({
    quoteQuantity: "0.2",
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.3",
          asset: quoteAsset,
        }),
      }),
    ],
  })

  assert.throws(() => resolveAggressiveSellFillAllocations({
    fill,
    inventoryLotId: "gc-buy-fill-1",
  }), /Quote commission exceeds SELL quote proceeds/)
})

test("rejects non-Fill and non-SELL inputs", () => {
  assert.throws(() => resolveAggressiveSellFillAllocations({
    fill: {},
    inventoryLotId: "gc-buy-fill-1",
  }), /requires a canonical Fill/)
  assert.throws(() => resolveAggressiveSellFillAllocations({
    fill: new Fill({
      tradeId: "gc-buy-not-sell",
      brokerOrderId: "gc-buy-order",
      market,
      side: "BUY",
      price: new Money({
        amount: "0.2",
        asset: quoteAsset,
      }),
      quantity: new Quantity({
        amount: "10",
        asset: baseAsset,
      }),
      quoteQuantity: new Money({
        amount: "2",
        asset: quoteAsset,
      }),
      commissions: [],
      commissionStatus: "COMPLETE",
    }),
    inventoryLotId: "gc-buy-fill-1",
  }), /requires a SELL Fill/)
})

test("rejects a GC SELL when third-asset commission value exceeds its quote proceeds", () => {
  const fill = makeSellFill({
    quoteQuantity: "0.2",
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.05",
          asset: feeAsset,
        }),
        quoteValue: new Money({
          amount: "0.3",
          asset: quoteAsset,
        }),
      }),
    ],
  })

  assert.throws(() => resolveAggressiveSellFillAllocations({
    fill,
    inventoryLotId: "gc-buy-fill-1",
  }), /net quote proceeds cannot be negative/)
})

