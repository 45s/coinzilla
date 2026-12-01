import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { divideDecimal } from "@coinzilla/utils"
import {
  applyAggressiveInventoryFill,
  createAggressiveInventoryBasisLedger,
  getAggressiveInventorySnapshot,
} from "./aggressive-inventory-basis.js"

const baseAsset = new Asset({
  id: "asset:ADA",
  code: "ADA",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const feeAsset = new Asset({
  id: "asset:BNB",
  code: "BNB",
})
const market = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset,
  quoteAsset,
})

function createFill({
  tradeId,
  side = "BUY",
  quantity,
  quoteQuantity,
  commissions = [],
} = {}) {
  const price = divideDecimal({
    left: quoteQuantity,
    right: quantity,
    scale: 18,
    rounding: "half-up",
  })
  return new Fill({
    tradeId,
    brokerOrderId: `broker-${tradeId}`,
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
    commissions,
    commissionStatus: "COMPLETE",
  })
}

function createCommission({
  amount,
  asset,
  quoteValue,
} = {}) {
  return {
    amount: new Money({
      amount,
      asset,
    }),
    ...(quoteValue === undefined
      ? {}
      : {
        quoteValue: new Money({
          amount: quoteValue,
          asset: quoteAsset,
        }),
      }),
  }
}

test("records BUY net quantity and quote cost including all commission valuations", () => {
  const fill = createFill({
    tradeId: "buy-fees",
    quantity: "1",
    quoteQuantity: "10",
    commissions: [
      createCommission({
        amount: "0.01",
        asset: baseAsset,
      }),
      createCommission({
        amount: "0.02",
        asset: quoteAsset,
      }),
      createCommission({
        amount: "0.001",
        asset: feeAsset,
        quoteValue: "0.03",
      }),
    ],
  })

  const result = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill,
  })

  assert.equal(result.applied, true)
  assert.equal(result.ledger.lots[0].buyFillId, fill.id)
  assert.equal(result.ledger.lots[0].remainingBaseQuantity, "0.99")
  assert.equal(result.ledger.lots[0].remainingQuoteCost, "10.05")
  assert.deepEqual(
    getAggressiveInventorySnapshot({
      ledger: result.ledger,
      marketId: market.id,
    }),
    {
      activeBaseQuantity: "0.99",
      activeBuyCostBasis: "10.05",
    },
  )
})

test("reduces BUY cost basis proportionally across partial SELL fills and clears the final lot", () => {
  const buy = createFill({
    tradeId: "buy-lot",
    quantity: "1",
    quoteQuantity: "100",
  })
  const opened = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buy,
  }).ledger
  const partialSell = createFill({
    tradeId: "sell-partial",
    side: "SELL",
    quantity: "0.25",
    quoteQuantity: "30",
  })
  const partial = applyAggressiveInventoryFill({
    ledger: opened,
    fill: partialSell,
    allocations: [
      {
        buyFillId: buy.id,
        baseDebit: "0.25",
      },
    ],
  })

  assert.equal(partial.ledger.lots[0].remainingBaseQuantity, "0.75")
  assert.equal(partial.ledger.lots[0].remainingQuoteCost, "75")
  assert.deepEqual(
    getAggressiveInventorySnapshot({
      ledger: partial.ledger,
      marketId: market.id,
    }),
    {
      activeBaseQuantity: "0.75",
      activeBuyCostBasis: "75",
    },
  )

  const finalSell = createFill({
    tradeId: "sell-final",
    side: "SELL",
    quantity: "0.75",
    quoteQuantity: "90",
  })
  const completed = applyAggressiveInventoryFill({
    ledger: partial.ledger,
    fill: finalSell,
    allocations: [
      {
        buyFillId: buy.id,
        baseDebit: "0.75",
      },
    ],
  })

  assert.equal(completed.ledger.lots[0].remainingBaseQuantity, "0")
  assert.equal(completed.ledger.lots[0].remainingQuoteCost, "0")
  assert.deepEqual(
    getAggressiveInventorySnapshot({
      ledger: completed.ledger,
      marketId: market.id,
    }),
    {
      activeBaseQuantity: "0",
      activeBuyCostBasis: "0",
    },
  )
})

test("treats identical fill replay as idempotent and rejects conflicting identity reuse", () => {
  const buy = createFill({
    tradeId: "buy-replay",
    quantity: "1",
    quoteQuantity: "10",
  })
  const opened = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buy,
  })
  const replay = applyAggressiveInventoryFill({
    ledger: opened.ledger,
    fill: buy,
  })

  assert.equal(replay.applied, false)
  assert.equal(replay.duplicate, true)
  assert.equal(replay.ledger, opened.ledger)

  const conflictingFill = createFill({
    tradeId: "buy-replay",
    quantity: "1",
    quoteQuantity: "11",
  })
  assert.throws(
    () => applyAggressiveInventoryFill({
      ledger: opened.ledger,
      fill: conflictingFill,
    }),
    /Conflicting execution facts/,
  )
})

test("rejects SELL allocations that do not exactly cover the base debit", () => {
  const buy = createFill({
    tradeId: "buy-allocation",
    quantity: "1",
    quoteQuantity: "10",
  })
  const opened = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buy,
  }).ledger
  const sell = createFill({
    tradeId: "sell-allocation",
    side: "SELL",
    quantity: "0.5",
    quoteQuantity: "5",
  })

  assert.throws(
    () => applyAggressiveInventoryFill({
      ledger: opened,
      fill: sell,
      allocations: [
        {
          buyFillId: buy.id,
          baseDebit: "0.49",
        },
      ],
    }),
    /must equal SELL quantity plus base commission/,
  )
  assert.throws(
    () => applyAggressiveInventoryFill({
      ledger: opened,
      fill: sell,
      allocations: [
        {
          buyFillId: buy.id,
          baseDebit: "1.01",
        },
      ],
    }),
    /exceeds remaining BUY allocation quantity/,
  )
})

test("requires a complete BUY fill and reliable third-asset commission valuation", () => {
  const missingQuoteValue = createFill({
    tradeId: "buy-unvalued-fee",
    quantity: "1",
    quoteQuantity: "10",
    commissions: [
      createCommission({
        amount: "0.001",
        asset: feeAsset,
      }),
    ],
  })

  assert.throws(
    () => applyAggressiveInventoryFill({
      ledger: createAggressiveInventoryBasisLedger(),
      fill: missingQuoteValue,
    }),
    /requires reliable quote-currency valuation/,
  )
})
