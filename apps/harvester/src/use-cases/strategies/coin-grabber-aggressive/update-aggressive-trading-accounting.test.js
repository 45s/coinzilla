import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  createAggressiveInventoryBasisLedger,
  getAggressiveInventorySnapshot,
} from "../../../domain/strategies/aggressive/aggressive-inventory-basis.js"
import { updateAggressiveTradingAccounting } from "./update-aggressive-trading-accounting.js"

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

function makeFill({
  tradeId,
  side = "BUY",
  quantity = "100",
  quoteQuantity = "10",
} = {}) {
  return new Fill({
    tradeId,
    brokerOrderId: `order-${tradeId}`,
    market,
    side,
    price: new Money({
      amount: "0.1",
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
  })
}

test("applies a GC BUY fill to its own Portfolio position and per-BUY basis ledger atomically", () => {
  const fill = makeFill({
    tradeId: "gc-buy-1",
  })
  const result = updateAggressiveTradingAccounting({
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    fill,
  })

  assert.equal(result.ok, true,
    "a valid GC BUY fill must update both immutable accounting projections")
  assert.equal(result.data.applied, true,
    "the first canonical GC BUY fill must be applied")
  assert.equal(result.data.portfolio.getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }).baseQuantity.amount, "100",
  "the GC position must own the confirmed net BUY quantity")
  assert.equal(result.data.portfolio.getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  }), undefined,
  "a GC BUY must never create or mutate a Conservative position")
  assert.deepEqual(getAggressiveInventorySnapshot({
    ledger: result.data.inventoryBasisLedger,
    marketId: market.id,
  }), {
    activeBaseQuantity: "100",
    activeBuyCostBasis: "10",
    cycleOriginalBuyCostBasis: "10",
    cycleConfirmedNetSaleProceeds: "0",
    activeOriginalBuyCostBasis: "10",
    activeConfirmedNetSaleProceeds: "0",
  }, "the GC per-BUY basis ledger must reconcile to the GC Portfolio position")
})

test("applies a GC SELL fill to its explicit originating BUY allocation", () => {
  const buyFill = makeFill({
    tradeId: "gc-buy-for-sell",
  })
  const bought = updateAggressiveTradingAccounting({
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  })
  const sellFill = makeFill({
    tradeId: "gc-sell-1",
    side: "SELL",
    quantity: "40",
    quoteQuantity: "5",
  })
  const sold = updateAggressiveTradingAccounting({
    portfolio: bought.data.portfolio,
    inventoryBasisLedger: bought.data.inventoryBasisLedger,
    fill: sellFill,
    allocations: [{
      buyFillId: buyFill.id,
      baseDebit: "40",
      netQuoteProceeds: "5",
    }],
  })

  assert.equal(sold.ok, true,
    "a SELL with complete explicit BUY-lot allocation must update both projections")
  assert.equal(sold.data.portfolio.getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }).baseQuantity.amount, "60",
  "GC Portfolio inventory must decrease by the confirmed SELL quantity")
  assert.deepEqual(getAggressiveInventorySnapshot({
    ledger: sold.data.inventoryBasisLedger,
    marketId: market.id,
  }), {
    activeBaseQuantity: "60",
    activeBuyCostBasis: "6",
    cycleOriginalBuyCostBasis: "10",
    cycleConfirmedNetSaleProceeds: "5",
    activeOriginalBuyCostBasis: "10",
    activeConfirmedNetSaleProceeds: "5",
  }, "the originating BUY lot must retain proportional remaining cost and confirmed proceeds")
})

test("rejects a GC SELL without explicit allocations without changing either projection", () => {
  const buyFill = makeFill({
    tradeId: "gc-buy-missing-allocation",
  })
  const bought = updateAggressiveTradingAccounting({
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  })
  const sellFill = makeFill({
    tradeId: "gc-sell-missing-allocation",
    side: "SELL",
    quantity: "10",
    quoteQuantity: "2",
  })
  const result = updateAggressiveTradingAccounting({
    portfolio: bought.data.portfolio,
    inventoryBasisLedger: bought.data.inventoryBasisLedger,
    fill: sellFill,
  })

  assert.equal(result.ok, false,
    "GC SELL accounting must fail closed when BUY-lot allocation facts are missing")
  assert.equal(result.data, undefined,
    "a rejected GC SELL must not publish partial accounting state")
  assert.equal(bought.data.portfolio.getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }).baseQuantity.amount, "100",
  "the original immutable Portfolio must remain unchanged")
  assert.equal(getAggressiveInventorySnapshot({
    ledger: bought.data.inventoryBasisLedger,
    marketId: market.id,
  }).activeBaseQuantity, "100",
  "the original immutable basis ledger must remain unchanged")
})

test("keeps repeated GC BUY execution delivery idempotent across both projections", () => {
  const fill = makeFill({
    tradeId: "gc-buy-duplicate",
  })
  const first = updateAggressiveTradingAccounting({
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    fill,
  })
  const duplicate = updateAggressiveTradingAccounting({
    portfolio: first.data.portfolio,
    inventoryBasisLedger: first.data.inventoryBasisLedger,
    fill,
  })

  assert.equal(duplicate.ok, true,
    "an identical canonical execution replay must be accepted as a duplicate")
  assert.equal(duplicate.data.applied, false,
    "a duplicate GC execution must not be applied twice")
  assert.equal(duplicate.data.duplicate, true,
    "both accounting projections must report the duplicate consistently")
  assert.equal(duplicate.data.portfolio, first.data.portfolio,
    "duplicate replay must preserve the immutable Portfolio instance")
  assert.equal(duplicate.data.inventoryBasisLedger, first.data.inventoryBasisLedger,
    "duplicate replay must preserve the immutable basis ledger instance")
})

test("rejects invalid accounting inputs before creating either projection", () => {
  const fill = makeFill({
    tradeId: "gc-invalid-input",
  })
  const validLedger = createAggressiveInventoryBasisLedger()

  const invalidPortfolio = updateAggressiveTradingAccounting({
    portfolio: {},
    inventoryBasisLedger: validLedger,
    fill,
  })
  const invalidLedger = updateAggressiveTradingAccounting({
    portfolio: new Portfolio(),
    inventoryBasisLedger: null,
    fill,
  })
  const invalidFill = updateAggressiveTradingAccounting({
    portfolio: new Portfolio(),
    inventoryBasisLedger: validLedger,
    fill: {},
  })

  assert.equal(invalidPortfolio.ok, false)
  assert.match(invalidPortfolio.errors[0].message, /requires a Portfolio/)
  assert.equal(invalidLedger.ok, false)
  assert.match(invalidLedger.errors[0].message, /requires an Aggressive inventory basis ledger/)
  assert.equal(invalidFill.ok, false)
  assert.match(invalidFill.errors[0].message, /requires a canonical Fill/)
})

test("rejects a GC Portfolio whose active quantity disagrees with the per-BUY basis ledger", () => {
  const existingFill = makeFill({
    tradeId: "gc-preexisting-position",
  })
  const seededPortfolio = new Portfolio().applyFill({
    fill: existingFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }).portfolio
  const nextFill = makeFill({
    tradeId: "gc-inconsistent-next-fill",
    quantity: "10",
    quoteQuantity: "1",
  })
  const result = updateAggressiveTradingAccounting({
    portfolio: seededPortfolio,
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    fill: nextFill,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /Portfolio quantity and per-BUY inventory basis are inconsistent/)
  assert.equal(seededPortfolio.getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  }).baseQuantity.amount, "100")
})

