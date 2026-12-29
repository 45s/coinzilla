import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import test from "node:test"
import assert from "node:assert/strict"
import { Asset, Commission, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { RecoveryLedger } from "../domain/recovery-ledger.js"
import { evaluateRecoveryCompletion } from "../domain/recovery-completion.js"
import {
  assertConservativeAccountingProjection,
  CONSERVATIVE_ACCOUNTING_ERROR_CODES,
  updateTradingAccounting,
} from "./update-trading-accounting.js"
import { createPortfolioCapabilities } from "./create-portfolio-capabilities.js"

const baseAsset = new Asset({ id: "doge",
code: "DOGE" })
const quoteAsset = new Asset({ id: "usdt",
code: "USDT" })
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

function makeFill({
  tradeId = "trade-1",
  side = "BUY",
  quantity = "100",
  quoteQuantity = "10",
  price = "0.1",
  commissions = [],
  commissionStatus = "COMPLETE",
  fillMarket = market,
} = {}) {
  return new Fill({
    tradeId,
    brokerOrderId: `order-${  tradeId}`,
    market: fillMarket,
    side,
    price: new Money({ amount: price,
asset: fillMarket.quoteAsset }),
    quantity: new Quantity({ amount: quantity,
asset: fillMarket.baseAsset }),
    quoteQuantity: new Money({ amount: quoteQuantity,
asset: fillMarket.quoteAsset }),
    commissions,
    commissionStatus,
  })
}

function applyAccountingFills({ fills, fillMarket = market }) {
  let portfolio = new Portfolio()
  let recoveryLedger = RecoveryLedger.empty({ market: fillMarket })

  for (const fill of fills) {
    const result = updateTradingAccounting({
      portfolio,
      recoveryLedger,
      fill,
    })
    assert.equal(result.ok, true, result.errors?.[0]?.message)
    assert.equal(result.data.applied, true)
    ;({ portfolio, recoveryLedger } = result.data)
  }

  return {
    portfolio,
    recoveryLedger,
  }
}

function makeCommissionedFill({
  tradeId,
  side = "BUY",
  quantity,
  quoteQuantity,
  baseCommission,
  quoteCommission,
}) {
  return makeFill({
    tradeId,
    side,
    quantity,
    quoteQuantity,
    commissions: [
      new Commission({
        amount: new Money({
          amount: baseCommission,
          asset: baseAsset,
        }),
      }),
      new Commission({
        amount: new Money({
          amount: quoteCommission,
          asset: quoteAsset,
        }),
      }),
    ],
  })
}

function makeThirdAssetCommission({ amount, quoteValue, asset }) {
  return new Commission({
    amount: new Money({
      amount,
      asset,
    }),
    quoteValue: new Money({
      amount: quoteValue,
      asset: quoteAsset,
    }),
  })
}

function createThirdAssetCommissionFills(thirdAsset) {
  return [
    makeFill({
      tradeId: "third-fee-buy-1",
      quantity: "100",
      quoteQuantity: "10",
      commissions: [
        makeThirdAssetCommission({
          amount: "0.001",
          quoteValue: "0.02",
          asset: thirdAsset,
        }),
        makeThirdAssetCommission({
          amount: "0.002",
          quoteValue: "0.01",
          asset: thirdAsset,
        }),
      ],
    }),
    makeFill({
      tradeId: "third-fee-buy-2",
      quantity: "50",
      quoteQuantity: "5",
      commissions: [
        makeThirdAssetCommission({
          amount: "0.002",
          quoteValue: "0.03",
          asset: thirdAsset,
        }),
      ],
    }),
    makeFill({
      tradeId: "third-fee-sell-1",
      side: "SELL",
      quantity: "40",
      quoteQuantity: "4.4",
      commissions: [
        makeThirdAssetCommission({
          amount: "0.001",
          quoteValue: "0.02",
          asset: thirdAsset,
        }),
      ],
    }),
    makeFill({
      tradeId: "third-fee-sell-2",
      side: "SELL",
      quantity: "50",
      quoteQuantity: "5.5",
      commissions: [
        makeThirdAssetCommission({
          amount: "0.001",
          quoteValue: "0.01",
          asset: thirdAsset,
        }),
      ],
    }),
  ]
}

function createCommissionBearingFills() {
  return [
    makeCommissionedFill({
      tradeId: "cycle-buy-1",
      quantity: "100",
      quoteQuantity: "10",
      baseCommission: "1",
      quoteCommission: "0.01",
    }),
    makeCommissionedFill({
      tradeId: "cycle-buy-2",
      quantity: "50",
      quoteQuantity: "5",
      baseCommission: "0.5",
      quoteCommission: "0.005",
    }),
    makeCommissionedFill({
      tradeId: "cycle-sell-1",
      side: "SELL",
      quantity: "40",
      quoteQuantity: "4.4",
      baseCommission: "0.4",
      quoteCommission: "0.004",
    }),
    makeCommissionedFill({
      tradeId: "cycle-sell-2",
      side: "SELL",
      quantity: "50",
      quoteQuantity: "5.5",
      baseCommission: "0.5",
      quoteCommission: "0.005",
    }),
  ]
}

function createFeeAdjustedRecoveryFills() {
  return [
    makeCommissionedFill({
      tradeId: "cycle-proof-buy",
      quantity: "100",
      quoteQuantity: "10",
      baseCommission: "1",
      quoteCommission: "0.01",
    }),
    makeCommissionedFill({
      tradeId: "cycle-proof-sell-1",
      side: "SELL",
      quantity: "48.5",
      quoteQuantity: "5.5",
      baseCommission: "0.485",
      quoteCommission: "0.01",
    }),
    makeCommissionedFill({
      tradeId: "cycle-proof-sell-2",
      side: "SELL",
      quantity: "48.5",
      quoteQuantity: "5.5",
      baseCommission: "0.485",
      quoteCommission: "0.01",
    }),
  ]
}

function createZroFill({ tradeId, brokerOrderId, fillMarket, price, quoteQuantity }) {
  return new Fill({
    tradeId,
    brokerOrderId,
    market: fillMarket,
    side: "BUY",
    price: new Money({
      amount: price,
      asset: fillMarket.quoteAsset,
    }),
    quantity: new Quantity({
      amount: "5",
      asset: fillMarket.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: fillMarket.quoteAsset,
    }),
    commissions: [
      new Commission({
        amount: new Money({
          amount: "0.005",
          asset: fillMarket.baseAsset,
        }),
      }),
    ],
    commissionStatus: "COMPLETE",
  })
}

function createZroTestnetFixture() {
  const zroAsset = new Asset({
    id: "zro",
    code: "ZRO",
  })
  const usdtAsset = new Asset({
    id: "usdt-zro-test",
    code: "USDT",
  })
  const zroMarket = new Market({
    venue: "binance",
    symbol: "ZROUSDT",
    baseAsset: zroAsset,
    quoteAsset: usdtAsset,
  })
  const fills = [
    createZroFill({
      tradeId: "9939",
      brokerOrderId: "698704",
      fillMarket: zroMarket,
      price: "1.792",
      quoteQuantity: "8.96",
    }),
    createZroFill({
      tradeId: "9940",
      brokerOrderId: "698746",
      fillMarket: zroMarket,
      price: "1.789",
      quoteQuantity: "8.945",
    }),
  ]

  return {
    zroMarket,
    fills,
  }
}


test("applies a canonical BUY fill to Portfolio and RecoveryLedger together", () => {
  const portfolio = new Portfolio()
  const recoveryLedger = RecoveryLedger.empty({ market })
  const result = updateTradingAccounting({
    portfolio,
    recoveryLedger,
    fill: makeFill({
      commissions: [
        new Commission({ amount: new Money({ amount: "0.01",
asset: quoteAsset }) }),
      ],
    }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.applied, true)
  assert.equal(result.data.portfolio.getPosition({ marketId: market.id }).baseQuantity.amount, "100")
  assert.equal(result.data.recoveryLedger.buyCost, "10.01")
  assert.equal(portfolio.positions.length, 0)
  assert.equal(recoveryLedger.buyCost, "0")
})

test("applies SELL proceeds net of actual quote commission to the recovery ledger", () => {
  const initial = updateTradingAccounting({
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market }),
    fill: makeFill(),
  }).data
  const result = updateTradingAccounting({
    portfolio: initial.portfolio,
    recoveryLedger: initial.recoveryLedger,
    fill: makeFill({
      tradeId: "sell-1",
      side: "SELL",
      quantity: "50",
      quoteQuantity: "5.5",
      commissions: [
        new Commission({ amount: new Money({ amount: "0.01",
asset: quoteAsset }) }),
      ],
    }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.recoveryLedger.netSellProceeds, "5.49")
  assert.equal(result.data.recoveryLedger.outstandingRecoveryAmount, "4.51")
  assert.equal(result.data.portfolio.getPosition({ marketId: market.id }).baseQuantity.amount, "50")
})

test("applies identical duplicate fills idempotently to both projections", () => {
  const fill = makeFill()
  const first = updateTradingAccounting({
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market }),
    fill,
  })
  const duplicate = updateTradingAccounting({
    portfolio: first.data.portfolio,
    recoveryLedger: first.data.recoveryLedger,
    fill,
  })

  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.data.applied, false)
  assert.equal(duplicate.data.duplicate, true)
  assert.equal(duplicate.data.portfolio, first.data.portfolio)
  assert.equal(duplicate.data.recoveryLedger, first.data.recoveryLedger)
})

test("fails closed on third-asset fees without quote valuation and accepts a reliable valuation", () => {
  const thirdAsset = new Asset({ id: "bnb",
code: "BNB" })
  const fill = makeFill({
    commissions: [
      new Commission({ amount: new Money({ amount: "0.001",
asset: thirdAsset }) }),
    ],
  })
  const portfolio = new Portfolio()
  const recoveryLedger = RecoveryLedger.empty({ market })
  const result = updateTradingAccounting({ portfolio,
recoveryLedger,
fill })

  assert.equal(result.ok, false)
  assert.equal(portfolio.positions.length, 0)
  assert.equal(recoveryLedger.buyCost, "0")
})


test("includes reliable third-asset commission valuation in Position.spent and RecoveryLedger cost mirror", () => {
  const thirdAsset = new Asset({ id: "bnb",
code: "BNB" })
  const result = updateTradingAccounting({
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market }),
    fill: makeFill({
      commissions: [new Commission({
        amount: new Money({ amount: "0.001",
asset: thirdAsset }),
        quoteValue: new Money({ amount: "0.02",
asset: quoteAsset }),
      })],
    }),
  })
  assert.equal(result.ok, true)
  const position = result.data.portfolio.getPosition({ marketId: market.id })
  assert.equal(position.spent.amount, "10.02")
  assert.equal(result.data.recoveryLedger.buyCost, "10.02")
})

test("preserves third-asset commission accounting across multiple BUY and SELL fills", () => {
  const thirdAsset = new Asset({
    id: "bnb",
    code: "BNB",
  })
  const { portfolio, recoveryLedger } = applyAccountingFills({
    fills: createThirdAssetCommissionFills(thirdAsset),
  })
  const position = portfolio.getPosition({ marketId: market.id })

  assert.equal(position.baseQuantity.amount, "60")
  assert.equal(position.spent.amount, "15.06")
  assert.equal(position.quoteNetCashFlow.amount, "-5.19")
  assert.equal(recoveryLedger.buyCost, "15.06")
  assert.equal(recoveryLedger.netSellProceeds, "9.87")
  assert.equal(recoveryLedger.outstandingRecoveryAmount, "5.19")
  assert.equal(position.quoteNetCashFlow.amount, `-${recoveryLedger.outstandingRecoveryAmount}`)
  assert.equal(portfolio.appliedFillIds.length, 4)
  assert.equal(recoveryLedger.appliedFillIds.length, 4)
})

test("rejects contradictory third-asset identities atomically across both accounting projections", () => {
  const thirdAsset = new Asset({ id: "bnb",
code: "BNB" })
  const contradictoryAsset = new Asset({ id: "bnb",
code: "BNB2" })
  const portfolio = new Portfolio()
  const recoveryLedger = RecoveryLedger.empty({ market })
  const originalPortfolio = portfolio.value
  const originalRecoveryLedger = recoveryLedger.value
  const result = updateTradingAccounting({
    portfolio,
    recoveryLedger,
    fill: makeFill({
      commissions: [
        new Commission({
          amount: new Money({ amount: "0.001",
asset: thirdAsset }),
          quoteValue: new Money({ amount: "0.02",
asset: quoteAsset }),
        }),
        new Commission({
          amount: new Money({ amount: "0.001",
asset: contradictoryAsset }),
          quoteValue: new Money({ amount: "0.02",
asset: quoteAsset }),
        }),
      ],
    }),
  })

  assert.equal(result.ok, false)
  assert.deepEqual(portfolio.value, originalPortfolio)
  assert.deepEqual(recoveryLedger.value, originalRecoveryLedger)
})

test("rejects a third-asset quote valuation whose asset code contradicts the market quote asset", () => {
  const thirdAsset = new Asset({ id: "bnb",
code: "BNB" })
  const contradictoryQuoteAsset = new Asset({ id: quoteAsset.id,
code: "USDC" })
  const portfolio = new Portfolio()
  const recoveryLedger = RecoveryLedger.empty({ market })
  const originalPortfolio = portfolio.value
  const originalRecoveryLedger = recoveryLedger.value
  const result = updateTradingAccounting({
    portfolio,
    recoveryLedger,
    fill: makeFill({
      commissions: [new Commission({
        amount: new Money({ amount: "0.001",
asset: thirdAsset }),
        quoteValue: new Money({ amount: "0.02",
asset: contradictoryQuoteAsset }),
      })],
    }),
  })

  assert.equal(result.ok, false)
  assert.deepEqual(portfolio.value, originalPortfolio)
  assert.deepEqual(recoveryLedger.value, originalRecoveryLedger)
})

test("rejects invalid application inputs", () => {
  assert.equal(updateTradingAccounting({
    portfolio: {},
    recoveryLedger: RecoveryLedger.empty({ market }),
    fill: makeFill(),
  }).ok, false)
  assert.equal(updateTradingAccounting({
    portfolio: new Portfolio(),
    recoveryLedger: {},
    fill: makeFill(),
  }).ok, false)
  assert.equal(updateTradingAccounting({
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market }),
    fill: {},
  }).ok, false)
})


test("rejects a wrong-market fill atomically when Portfolio accepts but RecoveryLedger rejects", () => {
  const otherMarket = new Market({
    venue: "binance",
    symbol: "DOGEUSDC",
    baseAsset,
    quoteAsset,
  })
  const portfolio = new Portfolio()
  const recoveryLedger = RecoveryLedger.empty({ market })
  const fill = makeFill({ fillMarket: otherMarket })

  assert.equal(portfolio.applyFill({ fill,
strategyId: StrategyId.COIN_GRABBER }).applied, true)
  const result = updateTradingAccounting({ portfolio,
recoveryLedger,
fill })

  assert.equal(result.ok, false)
  assert.equal(portfolio.positions.length, 0)
  assert.equal(recoveryLedger.buyCost, "0")
  assert.deepEqual(recoveryLedger.appliedFillIds, [])
})


test("accounts base and quote commissions atomically across Portfolio and RecoveryLedger", () => {
  const buy = makeFill({
    tradeId: "buy-base-and-quote-fees",
    commissions: [
      new Commission({ amount: new Money({ amount: "1",
asset: baseAsset }) }),
      new Commission({ amount: new Money({ amount: "0.01",
asset: quoteAsset }) }),
    ],
  })
  const bought = updateTradingAccounting({
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market }),
    fill: buy,
  })

  assert.equal(bought.ok, true)
  const positionAfterBuy = bought.data.portfolio.getPosition({ marketId: market.id })
  assert.equal(positionAfterBuy.baseQuantity.amount, "99")
  assert.equal(positionAfterBuy.quoteNetCashFlow.amount, "-10.01")
  assert.equal(bought.data.recoveryLedger.buyCost, "10.01")

  const sell = makeFill({
    tradeId: "sell-base-and-quote-fees",
    side: "SELL",
    quantity: "50",
    quoteQuantity: "6",
    commissions: [
      new Commission({ amount: new Money({ amount: "0.5",
asset: baseAsset }) }),
      new Commission({ amount: new Money({ amount: "0.02",
asset: quoteAsset }) }),
    ],
  })
  const sold = updateTradingAccounting({
    portfolio: bought.data.portfolio,
    recoveryLedger: bought.data.recoveryLedger,
    fill: sell,
  })

  assert.equal(sold.ok, true)
  const positionAfterSell = sold.data.portfolio.getPosition({ marketId: market.id })
  assert.equal(positionAfterSell.baseQuantity.amount, "48.5")
  assert.equal(positionAfterSell.quoteNetCashFlow.amount, "-4.03")
  assert.equal(sold.data.recoveryLedger.buyCost, "10.01")
  assert.equal(sold.data.recoveryLedger.netSellProceeds, "5.98")
})

test("aggregates multiple base and quote commission entries across both accounting projections", () => {
  const bought = updateTradingAccounting({
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market }),
    fill: makeFill({
      tradeId: "multi-commission-buy",
      quantity: "1",
      quoteQuantity: "0.1",
      commissions: [
        new Commission({ amount: new Money({ amount: "0.1",
asset: baseAsset }) }),
        new Commission({ amount: new Money({ amount: "0.2",
asset: baseAsset }) }),
        new Commission({ amount: new Money({ amount: "0.01",
asset: quoteAsset }) }),
        new Commission({ amount: new Money({ amount: "0.02",
asset: quoteAsset }) }),
      ],
    }),
  })

  assert.equal(bought.ok, true, "The BUY with multiple base and quote commission entries must apply to both projections.")
  const boughtPosition = bought.data.portfolio.getPosition({ marketId: market.id })
  assert.equal(boughtPosition.baseQuantity.amount, "0.7", "Position must subtract both base commissions (0.1 + 0.2) from the 1 base BUY.")
  assert.equal(boughtPosition.spent.amount, "0.13", "Position recovery cost must add both quote commissions (0.01 + 0.02) to 0.1 quote notional.")
  assert.equal(boughtPosition.quoteNetCashFlow.amount, "-0.13", "BUY quote cash flow must include both quote commission entries.")
  assert.equal(bought.data.recoveryLedger.buyCost, "0.13", "RecoveryLedger BUY cost must aggregate the same quote commission entries as Position.")

  const sold = updateTradingAccounting({
    portfolio: bought.data.portfolio,
    recoveryLedger: bought.data.recoveryLedger,
    fill: makeFill({
      tradeId: "multi-commission-sell",
      side: "SELL",
      quantity: "0.5",
      quoteQuantity: "0.12",
      commissions: [
        new Commission({ amount: new Money({ amount: "0.05",
asset: baseAsset }) }),
        new Commission({ amount: new Money({ amount: "0.05",
asset: baseAsset }) }),
        new Commission({ amount: new Money({ amount: "0.01",
asset: quoteAsset }) }),
        new Commission({ amount: new Money({ amount: "0.02",
asset: quoteAsset }) }),
      ],
    }),
  })

  assert.equal(sold.ok, true, "The SELL with multiple base and quote commission entries must apply to both projections.")
  const soldPosition = sold.data.portfolio.getPosition({ marketId: market.id })
  assert.equal(soldPosition.baseQuantity.amount, "0.1", "SELL must subtract gross quantity 0.5 and both base commissions (0.05 + 0.05) from active inventory.")
  assert.equal(soldPosition.spent.amount, "0.13", "SELL must preserve the accumulated BUY recovery cost basis.")
  assert.equal(soldPosition.quoteNetCashFlow.amount, "-0.04", "Net quote cash flow must equal -0.13 BUY outflow plus 0.09 SELL proceeds after both quote fees.")
  assert.equal(sold.data.recoveryLedger.buyCost, "0.13", "SELL must not rewrite the RecoveryLedger BUY cost.")
  assert.equal(sold.data.recoveryLedger.netSellProceeds, "0.09", "RecoveryLedger SELL proceeds must subtract both quote commission entries from 0.12.")
  assert.equal(sold.data.recoveryLedger.outstandingRecoveryAmount, "0.04", "Outstanding recovery must equal 0.13 BUY cost less 0.09 net SELL proceeds.")
})

test("reconciles multiple commission-bearing fills exactly across Portfolio and RecoveryLedger", () => {
  const { portfolio, recoveryLedger } = applyAccountingFills({
    fills: createCommissionBearingFills(),
  })
  const position = portfolio.getPosition({ marketId: market.id })

  assert.equal(position.baseQuantity.amount, "57.6")
  assert.equal(position.quoteNetCashFlow.amount, "-5.124")
  assert.equal(recoveryLedger.buyCost, "15.015")
  assert.equal(recoveryLedger.netSellProceeds, "9.891")
  assert.equal(recoveryLedger.outstandingRecoveryAmount, "5.124")
  assert.equal(
    position.quoteNetCashFlow.amount,
    `-${recoveryLedger.outstandingRecoveryAmount}`,
  )
  assert.equal(portfolio.appliedFillIds.length, 4)
  assert.equal(recoveryLedger.appliedFillIds.length, 4)
})

test("reconciles fee-adjusted Portfolio cash flow with RecoveryLedger cycle profit", () => {
  const { portfolio, recoveryLedger } = applyAccountingFills({
    fills: createFeeAdjustedRecoveryFills(),
  })
  const position = portfolio.getPosition({ marketId: market.id })
  const completion = evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.baseQuantity.amount,
    keepQuantity: "1",
    minProfit: "0.01",
  })

  assert.equal(position.baseQuantity.amount, "1.03")
  assert.equal(position.quoteNetCashFlow.amount, "0.97")
  assert.equal(recoveryLedger.buyCost, "10.01")
  assert.equal(recoveryLedger.netSellProceeds, "10.98")
  assert.equal(completion.eligible, false)
  assert.equal(completion.pause, false)
  assert.equal(completion.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH")
  assert.equal(completion.freeQuantity, "0")
  assert.equal(completion.realizedNetProfit, "0.97")
  assert.equal(position.quoteNetCashFlow.amount, completion.realizedNetProfit)
})

test("rejects unknown commission status without committing either accounting projection", () => {
  const portfolio = new Portfolio()
  const recoveryLedger = RecoveryLedger.empty({ market })
  const result = updateTradingAccounting({
    portfolio,
    recoveryLedger,
    fill: makeFill({ commissionStatus: "UNKNOWN" }),
  })

  assert.equal(result.ok, false)
  assert.equal(portfolio.positions.length, 0)
  assert.deepEqual(portfolio.appliedFillIds, [])
  assert.equal(recoveryLedger.buyCost, "0")
  assert.equal(recoveryLedger.netSellProceeds, "0")
  assert.deepEqual(recoveryLedger.appliedFillIds, [])
})

test("rejects conflicting replayed execution facts without changing either projection", () => {
  const first = updateTradingAccounting({
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market }),
    fill: makeFill({ tradeId: "replayed-execution",
quantity: "100",
quoteQuantity: "10" }),
  })
  assert.equal(first.ok, true)

  const conflicting = updateTradingAccounting({
    portfolio: first.data.portfolio,
    recoveryLedger: first.data.recoveryLedger,
    fill: makeFill({ tradeId: "replayed-execution",
quantity: "99",
quoteQuantity: "9.9" }),
  })

  assert.equal(conflicting.ok, false)
  assert.equal(conflicting.data, undefined)
  assert.equal(first.data.portfolio.getPosition({ marketId: market.id }).baseQuantity.amount, "100")
  assert.equal(first.data.recoveryLedger.buyCost, "10")
  assert.deepEqual(first.data.portfolio.appliedFillIds, ["binance:DOGEUSDT:replayed-execution"])
  assert.deepEqual(first.data.recoveryLedger.appliedFillIds, ["binance:DOGEUSDT:replayed-execution"])
})


test("reconciles the two observed ZROUSDT TESTNET executions exactly and deduplicates replays", () => {
  const { zroMarket, fills } = createZroTestnetFixture()
  const { portfolio, recoveryLedger } = applyAccountingFills({
    fills,
    fillMarket: zroMarket,
  })
  const position = portfolio.getPosition({ marketId: zroMarket.id })

  assert.equal(position.baseQuantity.amount, "9.99")
  assert.equal(position.quoteNetCashFlow.amount, "-17.905")
  assert.equal(recoveryLedger.buyCost, "17.905")
  assert.equal(recoveryLedger.netSellProceeds, "0")
  assert.equal(recoveryLedger.outstandingRecoveryAmount, "17.905")
  assert.equal(portfolio.appliedFillIds.length, 2)
  assert.equal(recoveryLedger.appliedFillIds.length, 2)

  const duplicate = updateTradingAccounting({
    portfolio,
    recoveryLedger,
    fill: fills[1],
  })
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.data.applied, false)
  assert.equal(duplicate.data.duplicate, true)
  assert.equal(duplicate.data.portfolio, portfolio)
  assert.equal(duplicate.data.recoveryLedger, recoveryLedger)
})



function createAdaTraceFixture() {
  const adaBaseAsset = new Asset({
    id: "ada",
    code: "ADA",
  })
  const adaQuoteAsset = new Asset({
    id: "usdt-ada",
    code: "USDT",
  })
  const adaMarket = new Market({
    venue: "binance",
    symbol: "ADAUSDT",
    baseAsset: adaBaseAsset,
    quoteAsset: adaQuoteAsset,
  })
  const fills = [
    makeFill({
      tradeId: "trace-ada-buy",
      side: "BUY",
      quantity: "50",
      quoteQuantity: "6.16",
      price: "0.1232",
      fillMarket: adaMarket,
      commissionStatus: "COMPLETE",
    }),
    makeFill({
      tradeId: "trace-ada-sell",
      side: "SELL",
      quantity: "49.9",
      quoteQuantity: "6.21754",
      price: "0.1246",
      fillMarket: adaMarket,
      commissionStatus: "COMPLETE",
    }),
  ]
  return {
    adaMarket,
    fills,
  }
}

function applyAccountingFillsWithReplays({ fills, fillMarket, replayCount } = {}) {
  let { portfolio, recoveryLedger } = applyAccountingFills({
    fills,
    fillMarket,
  })
  for (let replay = 0; replay < replayCount; replay += 1) {
    for (const fill of fills) {
      const result = updateTradingAccounting({
        portfolio,
        recoveryLedger,
        fill,
      })
      assert.equal(result.ok, true, result.errors?.[0]?.message)
      assert.equal(result.data.applied, false)
      assert.equal(result.data.duplicate, true)
      ;({ portfolio, recoveryLedger } = result.data)
    }
  }
  return {
    portfolio,
    recoveryLedger,
  }
}

test("keeps the ADA trace accounting and realized P&L stable across duplicate delivery", () => {
  const { adaMarket, fills } = createAdaTraceFixture()
  const { portfolio, recoveryLedger } = applyAccountingFillsWithReplays({
    fills,
    fillMarket: adaMarket,
    replayCount: 12,
  })
  const position = portfolio.getPosition({
    marketId: adaMarket.id,
    strategyId: StrategyId.COIN_GRABBER,
  })

  assert.equal(position.baseQuantity.amount, "0.1")
  assert.equal(position.totalBaseQuantity.amount, "0.1")
  assert.equal(recoveryLedger.netBaseQuantity, "0.1")
  assert.equal(position.spent.amount, "6.16")
  assert.equal(position.quoteNetCashFlow.amount, "0.05754")
  assert.equal(recoveryLedger.buyCost, "6.16")
  assert.equal(recoveryLedger.netSellProceeds, "6.21754")
  assert.equal(recoveryLedger.realizedNetProfit, "0.05754")
  assert.equal(portfolio.appliedFillIds.length, 2)
  assert.equal(recoveryLedger.appliedFillIds.length, 2)
  assert.deepEqual(
    portfolio.appliedFillFingerprints
      .filter((item) => item.strategyId === StrategyId.COIN_GRABBER)
      .map(({ id, fingerprint }) => ({
        id,
        fingerprint,
      })),
    recoveryLedger.appliedFillFingerprints,
    "The strategy Position and RecoveryLedger must retain the same canonical fill identities and fingerprints.",
  )
})

test("rejects a Position and RecoveryLedger that reuse a fill ID with different canonical facts", () => {
  const portfolioFill = makeFill({
    tradeId: "mismatched-accounting-fill",
    quantity: "100",
    quoteQuantity: "10",
  })
  const ledgerFill = makeFill({
    tradeId: "mismatched-accounting-fill",
    quantity: "99",
    quoteQuantity: "9.9",
  })
  const { portfolio } = new Portfolio().applyFill({
    fill: portfolioFill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const { ledger: recoveryLedger } = RecoveryLedger.empty({ market }).applyFill({
    fill: ledgerFill,
  })

  assert.throws(
    () => assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger,
      marketId: market.id,
    }),
    (error) => error.code === CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH,
  )
})


test("blocks Conservative evaluation when its Position and RecoveryLedger fill identities diverge", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: makeFill({
      tradeId: "snapshot-projection-mismatch",
    }),
    strategyId: StrategyId.COIN_GRABBER,
  })
  const recoveryLedger = RecoveryLedger.empty({ market })
  let evaluationCalls = 0
  const capabilities = createPortfolioCapabilities({
    state: { portfolio },
    initialRecoveryLedgers: new Map([[market.id, recoveryLedger]]),
    enqueueTransition: async (operation) => operation(),
    evaluateStrategy: () => {
      evaluationCalls += 1
      return { action: "HOLD" }
    },
    collectThirdAssetCommissions: async () => new Map(),
    captureThirdAssetCommissionBaselines: async () => new Map(),
    logger: { debug() {} },
  })

  assert.throws(
    () => capabilities.evaluateStrategy({
      marketMetadata: { market },
      marketPrice: { symbol: market.symbol },
    }),
    (error) => error.code === CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH,
  )
  assert.equal(evaluationCalls, 0,
    "The strategy must not display or act on a position whose canonical fill identities disagree with its accounting ledger.")
})

function createObservedAdaTraceFixture() {
  const adaBaseAsset = new Asset({
    id: "ada",
    code: "ADA",
  })
  const adaQuoteAsset = new Asset({
    id: "usdt-ada-trace",
    code: "USDT",
  })
  const adaMarket = new Market({
    venue: "binance",
    symbol: "ADAUSDT",
    baseAsset: adaBaseAsset,
    quoteAsset: adaQuoteAsset,
  })
  const fills = [
    makeFill({
      tradeId: "77487",
      side: "BUY",
      quantity: "50",
      quoteQuantity: "6.16000",
      price: "0.1232",
      fillMarket: adaMarket,
    }),
    makeFill({
      tradeId: "77633",
      side: "SELL",
      quantity: "49.9",
      quoteQuantity: "6.21754",
      price: "0.1246",
      fillMarket: adaMarket,
    }),
  ]
  return {
    market: adaMarket,
    fills,
  }
}

function replayObservedAdaFills({ portfolio, recoveryLedger, fills } = {}) {
  let currentPortfolio = portfolio
  let currentRecoveryLedger = recoveryLedger
  for (let replay = 0; replay < 12; replay += 1) {
    for (const fill of fills) {
      const result = updateTradingAccounting({
        portfolio: currentPortfolio,
        recoveryLedger: currentRecoveryLedger,
        fill,
      })
      assert.equal(result.ok, true, result.errors?.[0]?.message)
      assert.equal(result.data.applied, false)
      assert.equal(result.data.duplicate, true)
      currentPortfolio = result.data.portfolio
      currentRecoveryLedger = result.data.recoveryLedger
    }
  }
  return {
    portfolio: currentPortfolio,
    recoveryLedger: currentRecoveryLedger,
  }
}

test("reconciles the observed ADA fills exactly and keeps repeated deliveries zero-delta", () => {
  const { market: adaMarket, fills } = createObservedAdaTraceFixture()
  let { portfolio, recoveryLedger } = applyAccountingFills({
    fills,
    fillMarket: adaMarket,
  })
  ;({ portfolio, recoveryLedger } = replayObservedAdaFills({
    portfolio,
    recoveryLedger,
    fills,
  }))

  const position = portfolio.getPosition({
    marketId: adaMarket.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(position.baseQuantity.amount, "0.1")
  assert.equal(position.spent.amount, "6.16")
  assert.equal(recoveryLedger.netBaseQuantity, "0.1")
  assert.equal(recoveryLedger.buyCost, "6.16")
  assert.equal(recoveryLedger.netSellProceeds, "6.21754")
  assert.equal(recoveryLedger.realizedNetProfit, "0.05754")
  assert.equal(portfolio.appliedFillIds.length, 2)
  assert.equal(recoveryLedger.appliedFillIds.length, 2)
})
