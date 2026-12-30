import test from "node:test"
import assert from "node:assert/strict"
import * as support from "./strategy.test-support.js"
const {
  StrategyId,
  Portfolio,
  RecoveryLedger,
  evaluateConservativeStrategy,
  evaluateRecoveryCompletion,
  baseAsset,
  quoteAsset,
  market,
  marketMetadata,
  pairConfig,
  settings,
  marketPrice,
  makeBoughtState,
  withExchangeRuleOverrides,
  createDustMarketMetadata,
  applyDustFill,
  createDogeDustScenario,
  createZroDustScenario,
} = support

test("blocks the next BUY while the recovery SELL acknowledgement is pending or unknown", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()

  for (const status of ["PENDING", "UNKNOWN"]) {
    const decision = evaluateConservativeStrategy({
      marketPrice,
      pairConfig,
      settings,
      portfolio,
      recoveryLedger,
      marketMetadata,
      activeOrders: [{
        market,
        side: "SELL",
        status,
        remainingQuantity: new Quantity({
          amount: "99",
          asset: baseAsset,
        }),
      }],
      lastBuyPrice: "0.1",
    })

    assert.deepEqual(
      decision.actions,
      [],
      `A ${  status  } recovery SELL must not be bypassed by submitting the next standing BUY.`,
    )
    assert.equal(
      decision.action,
      "NO_ACTION",
      `The strategy must wait for an acknowledged recovery SELL before enabling the next BUY; current SELL status: ${  status}`,
    )
  }
})



test("continues selling residual inventory after cumulative recovery profit is already secured", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeProfitableResidualState()
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata: {
      ...marketMetadata,
      tradingRules: {
        constraints: marketMetadata.tradingRules.constraints.map((rule) =>
          withExchangeRuleOverrides({
            rule,
            quantityIncrement: "0.1",
            minimumNotional: "0.05",
          })
        ),
      },
    },
    lastBuyPrice: "0.1",
  })

  const sell = decision.actions.find((action) => action.side === "SELL")
  assert.equal(recoveryLedger.outstandingRecoveryAmount, "0")
  assert.equal(recoveryLedger.realizedNetProfit, "0.78")
  assert.equal(portfolio.getPosition({ symbol: market.symbol }).baseQuantity.amount, "2")
  assert.deepEqual({ price: sell.price,
quantity: sell.quantity,
reason: sell.reason }, {
    price: "0.1",
    quantity: "1",
    reason: "SELL_RESIDUAL_INVENTORY_ABOVE_KEEP_QUANTITY",
  })
})



test("fails closed when active inventory has no positive recovery cost basis", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()
  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger: new RecoveryLedger({
      market,
      buyCost: "0",
      netSellProceeds: "0",
      appliedFillIds: recoveryLedger.appliedFillIds,
      appliedFillFingerprints: recoveryLedger.appliedFillFingerprints,
    }),
    marketMetadata,
    lastBuyPrice: "0.1",
  }), /Position\.spent and legacy RecoveryLedger cost mirror diverged/)

  const proceedsOnlyLedger = new RecoveryLedger({
    market,
    buyCost: "0",
    netSellProceeds: "1",
  })
  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger: proceedsOnlyLedger,
    marketMetadata,
    lastBuyPrice: "0.1",
  }), /Position\.spent and legacy RecoveryLedger cost mirror diverged/)
})




test("does not require a next BUY reference while recovery remains active", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata,
  })

  assert.deepEqual(
    decision.actions.map(({ side }) => side),
    ["SELL"],
    "The strategy must plan recovery SELL without evaluating or inventing a next-cycle BUY reference.",
  )
})




test("classifies the ADA 0.1 residual as MIN_NOTIONAL when one fee-reserved step cannot be sold", () => {
  const adaBaseAsset = new Asset({
    id: "asset:ADA",
    code: "ADA",
  })
  const adaMarket = new Market({
    venue: "binance",
    symbol: "ADAUSDT",
    baseAsset: adaBaseAsset,
    quoteAsset,
  })
  const metadata = createDustMarketMetadata({
    market: adaMarket,
    priceIncrement: "0.0001",
    quantityIncrement: "0.1",
    minQuantity: "0.1",
    minNotional: "5",
  })
  const state = createAdaResidualState({
    adaMarket,
    adaBaseAsset,
  })
  const position = state.portfolio.getPosition({
    symbol: "ADAUSDT",
  })
  const decision = evaluateAdaResidualState({
    state,
    metadata,
  })

  assert.equal(position.quantity.amount, "0.1")
  assert.equal(position.spent.amount, "15.215")
  assert.equal(state.recoveryLedger.netSellProceeds, "15.26410062")
  assert.equal(decision.actions.some((action) => action.side === "SELL"), false)
  assert.deepEqual(decision.inventoryDisposition, {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: "0.1",
    reason: "MIN_NOTIONAL",
    minimumQuantity: "0.1",
    minimumNotional: "5",
    evaluatedQuantity: "0.1",
    evaluatedNotional: "0.01531",
    evaluatedPrice: "0.1531",
  })

  assertAdaRecoveryCompletionProfitBoundaries({
    state,
    position,
    inventoryDisposition: decision.inventoryDisposition,
  })
})


