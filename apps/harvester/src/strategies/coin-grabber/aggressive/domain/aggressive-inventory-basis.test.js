import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Commission, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { divideDecimal } from "@coinzilla/utils"
import {
  applyAggressiveInventoryFill,
  createAggressiveInventoryBasisLedger,
  createAggressiveSellAllocationFingerprint,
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
  return new Commission({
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
  })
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
      cycleOriginalBuyCostBasis: "10.05",
      cycleConfirmedNetSaleProceeds: "0",
      activeOriginalBuyCostBasis: "10.05",
      activeConfirmedNetSaleProceeds: "0",
    },
  )
})

function openBuyLot({ tradeId = "buy-lot" } = {}) {
  const buy = createFill({
    tradeId,
    quantity: "1",
    quoteQuantity: "100",
  })
  const { ledger } = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buy,
  })
  return {
    buy,
    ledger,
  }
}

function applyLotSell({ ledger, buyFill, tradeId, quantity, quoteQuantity } = {}) {
  const fill = createFill({
    tradeId,
    side: "SELL",
    quantity,
    quoteQuantity,
  })
  return applyAggressiveInventoryFill({
    ledger,
    fill,
    allocations: [
      {
        buyFillId: buyFill.id,
        baseDebit: quantity,
        netQuoteProceeds: quoteQuantity,
      },
    ],
  })
}

test("reduces BUY cost basis proportionally on a partial SELL", () => {
  const { buy, ledger } = openBuyLot()
  const partial = applyLotSell({
    ledger,
    buyFill: buy,
    tradeId: "sell-partial",
    quantity: "0.25",
    quoteQuantity: "30",
  })

  assert.equal(partial.ledger.lots[0].remainingBaseQuantity, "0.75")
  assert.equal(partial.ledger.lots[0].remainingQuoteCost, "75")
})

test("clears the remaining BUY basis exactly when the lot is fully sold", () => {
  const { buy, ledger } = openBuyLot()
  const partial = applyLotSell({
    ledger,
    buyFill: buy,
    tradeId: "sell-partial-before-final",
    quantity: "0.25",
    quoteQuantity: "30",
  })
  const completed = applyLotSell({
    ledger: partial.ledger,
    buyFill: buy,
    tradeId: "sell-final",
    quantity: "0.75",
    quoteQuantity: "90",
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
      cycleOriginalBuyCostBasis: "100",
      cycleConfirmedNetSaleProceeds: "120",
      activeOriginalBuyCostBasis: "0",
      activeConfirmedNetSaleProceeds: "0",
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

test("fingerprints explicit SELL allocations by their exact lot and financial facts", () => {
  const first = [{
    buyFillId: "buy-lot-a",
    baseDebit: "0.25",
    netQuoteProceeds: "30",
  }]
  const differentLot = [{
    buyFillId: "buy-lot-b",
    baseDebit: "0.25",
    netQuoteProceeds: "30",
  }]
  const differentProceeds = [{
    buyFillId: "buy-lot-a",
    baseDebit: "0.25",
    netQuoteProceeds: "29.99",
  }]

  const firstFingerprint = createAggressiveSellAllocationFingerprint({
    allocations: first,
  })

  assert.notEqual(firstFingerprint, createAggressiveSellAllocationFingerprint({
    allocations: differentLot,
  }), "A different originating BUY lot must produce a different allocation fingerprint.")
  assert.notEqual(firstFingerprint, createAggressiveSellAllocationFingerprint({
    allocations: differentProceeds,
  }), "Different net proceeds must produce a different allocation fingerprint.")
  assert.equal(firstFingerprint, createAggressiveSellAllocationFingerprint({
    allocations: first,
  }), "Identical explicit allocation facts must produce a stable fingerprint.")
})

test("replays a SELL fill exactly once and rejects changed lot allocation", () => {
  const { buy, ledger } = openBuyLot({
    tradeId: "buy-sell-replay",
  })
  const sell = createFill({
    tradeId: "sell-replay",
    side: "SELL",
    quantity: "0.25",
    quoteQuantity: "30",
  })
  const allocations = [
    {
      buyFillId: buy.id,
      baseDebit: "0.25",
      netQuoteProceeds: "30",
    },
  ]
  const applied = applyAggressiveInventoryFill({
    ledger,
    fill: sell,
    allocations,
  })
  const replay = applyAggressiveInventoryFill({
    ledger: applied.ledger,
    fill: sell,
    allocations,
  })

  assert.equal(replay.duplicate, true)
  assert.equal(replay.ledger, applied.ledger)
  assert.throws(
    () => applyAggressiveInventoryFill({
      ledger: applied.ledger,
      fill: sell,
      allocations: [
        {
          buyFillId: buy.id,
          baseDebit: "0.24",
          netQuoteProceeds: "30",
        },
      ],
    }),
    /Conflicting SELL allocation facts/,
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
          netQuoteProceeds: "5",
        },
      ],
    }),
    /must equal SELL quantity plus base commission/,
  )
  const oversell = createFill({
    tradeId: "sell-oversell",
    side: "SELL",
    quantity: "1.01",
    quoteQuantity: "10.1",
  })
  assert.throws(
    () => applyAggressiveInventoryFill({
      ledger: opened,
      fill: oversell,
      allocations: [
        {
          buyFillId: buy.id,
          baseDebit: "1.01",
          netQuoteProceeds: "10.1",
        },
      ],
    }),
    /exceeds remaining BUY allocation quantity/,
  )
})

test("rejects SELL lot allocations that do not sum to canonical net quote proceeds", () => {
  const { buy, ledger } = openBuyLot({
    tradeId: "buy-proceeds-mismatch",
  })
  const sell = createFill({
    tradeId: "sell-proceeds-mismatch",
    side: "SELL",
    quantity: "0.25",
    quoteQuantity: "30",
  })

  assert.throws(
    () => applyAggressiveInventoryFill({
      ledger,
      fill: sell,
      allocations: [
        {
          buyFillId: buy.id,
          baseDebit: "0.25",
          netQuoteProceeds: "29.99",
        },
      ],
    }),
    /SELL allocation net proceeds must equal fill net quote proceeds/,
  )
})

test("allocates net SELL proceeds after quote and third-asset fees to the originating BUY lot", () => {
  const buy = createFill({
    tradeId: "buy-sell-fees",
    quantity: "1",
    quoteQuantity: "10",
  })
  const { ledger } = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buy,
  })
  const sell = createFill({
    tradeId: "sell-fees",
    side: "SELL",
    quantity: "0.5",
    quoteQuantity: "6",
    commissions: [
      createCommission({
        amount: "0.005",
        asset: baseAsset,
      }),
      createCommission({
        amount: "0.01",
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
    ledger,
    fill: sell,
    allocations: [
      {
        buyFillId: buy.id,
        baseDebit: "0.505",
        netQuoteProceeds: "5.96",
      },
    ],
  })

  assert.equal(result.ledger.lots[0].remainingBaseQuantity, "0.495")
  assert.equal(result.ledger.lots[0].remainingQuoteCost, "4.95")
  assert.equal(result.ledger.lots[0].confirmedNetSaleProceeds, "5.96")
  assert.deepEqual(
    getAggressiveInventorySnapshot({
      ledger: result.ledger,
      marketId: market.id,
    }),
    {
      activeBaseQuantity: "0.495",
      activeBuyCostBasis: "4.95",
      cycleOriginalBuyCostBasis: "10",
      cycleConfirmedNetSaleProceeds: "5.96",
      activeOriginalBuyCostBasis: "10",
      activeConfirmedNetSaleProceeds: "5.96",
    },
  )
})

test("recovery snapshot excludes fully liquidated historical lots from active-lot economics", () => {
  const closedBuy = createFill({
    tradeId: "closed-historical-buy",
    quantity: "1",
    quoteQuantity: "100",
  })
  const activeBuy = createFill({
    tradeId: "current-active-buy",
    quantity: "1",
    quoteQuantity: "50",
  })
  const openedClosedBuy = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: closedBuy,
  })
  const closedLot = applyLotSell({
    ledger: openedClosedBuy.ledger,
    buyFill: closedBuy,
    tradeId: "closed-historical-sell",
    quantity: "1",
    quoteQuantity: "110",
  })
  const openedActiveBuy = applyAggressiveInventoryFill({
    ledger: closedLot.ledger,
    fill: activeBuy,
  })
  const partiallySoldActiveLot = applyLotSell({
    ledger: openedActiveBuy.ledger,
    buyFill: activeBuy,
    tradeId: "current-partial-sell",
    quantity: "0.25",
    quoteQuantity: "20",
  })

  assert.deepEqual(
    getAggressiveInventorySnapshot({
      ledger: partiallySoldActiveLot.ledger,
      marketId: market.id,
    }),
    {
      activeBaseQuantity: "0.75",
      activeBuyCostBasis: "37.5",
      cycleOriginalBuyCostBasis: "150",
      cycleConfirmedNetSaleProceeds: "130",
      activeOriginalBuyCostBasis: "50",
      activeConfirmedNetSaleProceeds: "20",
    },
    "recovery economics must include only still-open BUY lots while preserving their partial SELL proceeds",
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
