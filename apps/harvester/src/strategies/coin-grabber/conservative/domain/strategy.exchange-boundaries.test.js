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

test("does not duplicate an already active BUY on repeated price events", () => {
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio: new Portfolio(),
    marketMetadata,
    activeOrders: [{
      market,
      side: "BUY",
      status: "OPEN",
    }],
  })
  assert.equal(decision.action, "NO_ACTION")
  assert.deepEqual(decision.actions, [])
})


test("plans only a recovery SELL while a filled Position remains active", () => {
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
    lastBuyPrice: "0.1",
  })
  assert.deepEqual(decision.actions, [{
    side: "SELL",
    purpose: "RECOVERY_SELL",
    type: "LIMIT_MAKER",
    price: "0.102",
    quantity: "99",
    reason: "RECOVER_INVESTED_CAPITAL_AND_MIN_PROFIT",
    requiredNetProceeds: "10.01",
  }], "An active recovery Position must not produce a next standing BUY.")
})

test("rejects missing exchange increments and invalid strategy context", () => {
  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio: new Portfolio(),
    marketMetadata: { ...marketMetadata,
tradingRules: { constraints: [] } },
  }), /PRICE_INCREMENT/)
  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio: {},
    marketMetadata,
  }), /requires a Portfolio/)
})


test("keeps recovery SELL eligible while investment limits cannot reopen BUY during an active cycle", () => {
  for (const scenario of [
    {
      investmentLimit: "19.9",
    },
    {
      investmentLimit: "19.901",
      expectedBuy: true,
    },
    {
      investmentLimit: "19.899",
    },
    {
      investmentLimit: "15",
      expectedBuy: false,
    },
  ]) {
    assertInvestmentCapScenario(scenario)
  }
})

test("includes the actual BUY quote commission in the recovery SELL limit price", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState({ quoteCommission: "0.2" })
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata,
    lastBuyPrice: "0.1",
  })

  const sell = decision.actions.find((action) => action.side === "SELL")
  assert.equal(recoveryLedger.buyCost, "10.2")
  assert.equal(sell.price, "0.104")
})

function makeProfitableResidualState({
  soldQuantity = "98",
  quoteQuantity = "10.78",
} = {}) {
  const bought = makeBoughtState()
  const fill = new Fill({
    tradeId: "sell-1",
    brokerOrderId: "sell-order-1",
    market,
    side: "SELL",
    price: new Money({ amount: "0.11",
asset: quoteAsset }),
    quantity: new Quantity({ amount: soldQuantity,
asset: baseAsset }),
    quoteQuantity: new Money({ amount: quoteQuantity,
asset: quoteAsset }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  return {
    portfolio: bought.portfolio.applyFill({ fill,
strategyId: StrategyId.COIN_GRABBER }).portfolio,
    recoveryLedger: bought.recoveryLedger.applyFill({ fill,
strategyId: StrategyId.COIN_GRABBER }).ledger,
  }
}


test("combines exchange-constrained dust with a later BUY and preserves the full recovery basis", () => {
  const dustState = makeProfitableResidualState({ soldQuantity: "98.95",
quoteQuantity: "10.8845" })
  const laterBuy = new Fill({
    tradeId: "later-buy-after-dust",
    brokerOrderId: "later-buy-order",
    market,
    side: "BUY",
    price: new Money({ amount: "0.1",
asset: quoteAsset }),
    quantity: new Quantity({ amount: "100",
asset: baseAsset }),
    quoteQuantity: new Money({ amount: "10",
asset: quoteAsset }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const {portfolio} = dustState.portfolio.applyFill({ fill: laterBuy,
strategyId: StrategyId.COIN_GRABBER })
  const recoveryLedger = dustState.recoveryLedger.applyFill({ fill: laterBuy,
strategyId: StrategyId.COIN_GRABBER }).ledger
  const position = portfolio.getPosition({ symbol: market.symbol })

  assert.equal(position.quantity.amount, "101.05")
  assert.equal(position.spent.amount, "20")
  assert.equal(recoveryLedger.buyCost, "20")
  assert.equal(recoveryLedger.netSellProceeds, "10.8845")

  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata,
    lastBuyPrice: "0.1",
  })
  const sell = decision.actions.find((action) => action.side === "SELL")
  assert.ok(sell)
  assert.equal(sell.quantity, "100")
  assert.equal(sell.reason, "RECOVER_INVESTED_CAPITAL_AND_MIN_PROFIT")
  assert.equal(decision.inventoryDisposition, undefined)
})


test("keeps recovery SELL eligible without evaluating a new BUY below MIN_NOTIONAL", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig: { ...pairConfig,
orderQuantity: 1 },
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata,
    lastBuyPrice: "0.1",
  })

  assert.equal(decision.actions.some((action) => action.side === "SELL"), true)
  assert.equal(decision.actions.some((action) => action.side === "BUY"), false)
  assert.deepEqual(
    decision.actions.map(({ side }) => side),
    ["SELL"],
    "An active recovery cycle suppresses BUY admission before exchange-specific BUY sizing is evaluated.",
  )
})


test("defers a BUY that rounds to zero at the exchange quantity step", () => {
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig: { ...pairConfig,
orderQuantity: 0.5 },
    settings,
    portfolio: new Portfolio(),
    marketMetadata,
  })

  assert.deepEqual(decision.actions, [])
  assert.deepEqual(decision.buyDisposition, {
    status: "EXCHANGE_CONSTRAINED_BUY",
    reason: "QUANTITY_INCREMENT",
    configuredQuantity: "0.5",
    quantityStepSize: "1",
  })
})


test("fails closed when RecoveryLedger has cycle accounting but Portfolio has no Position", () => {
  const { recoveryLedger } = makeBoughtState()
  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio: new Portfolio(),
    recoveryLedger,
    marketMetadata,
  }), /cycle accounting without an active Position/)
})



test("blocks the next BUY when the required recovery SELL exceeds MAX_PRICE", () => {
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
    marketMetadata: {
      ...marketMetadata,
      tradingRules: {
        constraints: [
          ...marketMetadata.tradingRules.constraints,
          { type: "MAX_PRICE",
status: "SUPPORTED",
value: { amount: "0.101" } },
        ],
      },
    },
    lastBuyPrice: "0.1",
  })

  assert.deepEqual(
    decision.actions,
    [],
    "A MAX_PRICE-blocked recovery SELL must prevent the next standing BUY from being submitted.",
  )
  assert.equal(
    decision.action,
    "NO_ACTION",
    "The strategy must fail closed instead of returning an executable BUY while recovery SELL pricing is blocked.",
  )
  assert.deepEqual(
    decision.inventoryDisposition,
    {
      status: "PRICE_FILTER_BLOCKED",
      quantity: "99",
      reason: "MAX_PRICE",
      requiredPrice: "0.102",
      maximumPrice: "0.101",
      evaluatedPrice: "0.102",
      evaluatedNotional: "10.098",
    },
    "The decision must preserve the exact blocked recovery inventory and exchange price-filter evidence.",
  )
})


test("reconciles actual DOGE fills and keeps the 1.8 DOGE excess as MIN_NOTIONAL dust", () => {
  const {
    portfolio,
    recoveryLedger,
    metadata
  } = createDogeDustScenario()
  const position = portfolio.getPosition({ symbol: "DOGEUSDT" })
  assert.equal(position.quantity.amount, "2.8", "After the three DOGE BUY fills and SELL recovery, active quantity must match the retained strategy position.")
  assert.equal(position.spent.amount, "85.836", "The three DOGE BUY fills must accumulate their exact quote notional in Position cost basis.")
  assert.equal(recoveryLedger.buyCost, "85.836", "RecoveryLedger must mirror the accumulated quote cost of all three DOGE BUY fills.")
  assert.equal(recoveryLedger.netSellProceeds, "85.8466674", "RecoveryLedger must accumulate the exact net quote proceeds from the DOGE SELL fills.")

  const completion = evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.quantity.amount,
    keepQuantity: "1",
    minProfit: "0.01",
  })
  assert.equal(completion.eligible, false, "Recovery must remain incomplete while exchange-constrained DOGE inventory still requires sell-through.")
  assert.equal(completion.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH", "The DOGE residual must be classified for sell-through rather than retained as free inventory.")
  assert.equal(completion.freeQuantity, "0", "No DOGE quantity may be allocated to free inventory before sell-through completes.")

  const decision = evaluateConservativeStrategy({
    marketPrice: { symbol: "DOGEUSDT",
price: "0.07185",
timestamp: 100 },
    pairConfig: {
      priceStepPercent: 0.05,
      orderQuantity: "400",
      keepQuantity: 1,
      minProfit: 0.01,
      fees: {
        makerRate: "0.001",
        takerRate: "0.001"
      },
    },
    settings: {},
    portfolio,
    recoveryLedger,
    marketMetadata: metadata,
    lastBuyPrice: "0.07153",
  })
  assert.equal(decision.actions.some((action) => action.side === "SELL"), false)
  assert.equal(decision.inventoryDisposition.status, "EXCHANGE_CONSTRAINED_DUST", "The DOGE residual must be classified as exchange-constrained dust.")
  assert.equal(decision.inventoryDisposition.reason, "MIN_NOTIONAL", "The DOGE dust blocker must identify the minimum-notional filter.")
  assert.equal(decision.inventoryDisposition.quantity, "1.8", "The full DOGE residual quantity must be retained in the dust disposition.")
  assert.equal(decision.inventoryDisposition.evaluatedQuantity, "1", "The DOGE quantity evaluated for the exchange filter must remain independently exact.")
  assert.equal(decision.inventoryDisposition.evaluatedNotional, "0.07185", "The DOGE evaluated notional must match the exact residual quantity and current price.")
})


test("fails closed when an active Position is missing its RecoveryLedger", () => {
  const { portfolio } = makeBoughtState()

  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    marketMetadata,
  }), /active Position requires its recovery proceeds ledger/)
})


test("fails closed when active recovery SELL commitments exceed sellable Position inventory", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()

  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata,
    activeOrders: [{
      market,
      side: "SELL",
      status: "OPEN",
      remainingQuantity: new Quantity({
        amount: "100",
        asset: baseAsset,
      }),
    }],
  }), /Aggregate active Conservative recovery SELL commitments exceed sellable Position inventory/)
})


test("sells the fee-reserved 1.7 DOGE quantity from the incident 2.8 DOGE residual under explicit sellable test filters", () => {
  const {
    portfolio,
    recoveryLedger,
    metadata
  } = createDogeIncidentResidualScenario()
  const position = portfolio.getPosition({ symbol: "DOGEUSDT" })
  assert.equal(position.quantity.amount, "2.8")
  assert.equal(recoveryLedger.realizedNetProfit, "0.01484076")
  const sellableMetadata = {
    ...metadata,
    tradingRules: {
      constraints: metadata.tradingRules.constraints.map((rule) =>
        withExchangeRuleOverrides({
          rule,
          quantityIncrement: "0.1",
          minimumNotional: "0.05",
        })
      ),
    },
  }
  const decision = evaluateIncidentResidual({
    symbol: "DOGEUSDT",
    price: "0.05719",
    keepQuantity: 1,
    orderQuantity: "400",
    portfolio,
    recoveryLedger,
    incidentMarketMetadata: sellableMetadata,
    lastBuyPrice: "0.0569",
  })
  const sell = decision.actions.find((action) => action.side === "SELL")
  assert.equal(sell?.quantity, "1.7")
  assert.equal(sell?.reason, "SELL_RESIDUAL_INVENTORY_ABOVE_KEEP_QUANTITY")
  assert.equal(decision.actions.some((action) => action.side === "BUY"), false)
  const completion = evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.quantity.amount,
    keepQuantity: "1",
    minProfit: "0.01",
  })
  assert.equal(completion.eligible, false)
  assert.equal(completion.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH")
  assert.equal(completion.freeQuantity, "0")
})


test("classifies a residual below MIN_QUANTITY without fabricating a recovery SELL", () => {
  const decision = evaluateDogeIncidentResidualAtFilters({
    quantityIncrement: "0.1",
    minQuantity: "1.8",
    minNotional: "0.05",
  })
  assert.equal(decision.actions.some((action) => action.side === "SELL"), false)
  assert.equal(decision.inventoryDisposition.status, "EXCHANGE_CONSTRAINED_DUST")
  assert.equal(decision.inventoryDisposition.reason, "MIN_QUANTITY")
  assert.equal(decision.inventoryDisposition.quantity, "1.8")
})


test("sells the residual exactly at the MIN_QUANTITY boundary", () => {
  const decision = evaluateDogeIncidentResidualAtFilters({
    quantityIncrement: "0.1",
    minQuantity: "1.7",
    minNotional: "0.05",
  })
  assert.equal(decision.actions.find((action) => action.side === "SELL")?.quantity, "1.7")
})


test("sells the residual exactly at the QUANTITY_INCREMENT boundary", () => {
  const decision = evaluateDogeIncidentResidualAtFilters({
    quantityIncrement: "1.7",
    minQuantity: "0.1",
    minNotional: "0.05",
  })
  assert.equal(decision.actions.find((action) => action.side === "SELL")?.quantity, "1.7")
})


test("sells the residual exactly at the MIN_NOTIONAL boundary", () => {
  const decision = evaluateDogeIncidentResidualAtFilters({
    quantityIncrement: "0.1",
    minQuantity: "0.1",
    minNotional: "0.097223",
  })
  assert.equal(decision.actions.find((action) => action.side === "SELL")?.quantity, "1.7")
})


test("classifies the incident 2.8 DOGE residual as dust only with explicit minimum-notional test filters", () => {
  const {
    portfolio,
    recoveryLedger,
    metadata
  } = createDogeIncidentResidualScenario()
  const position = portfolio.getPosition({ symbol: "DOGEUSDT" })
  const decision = evaluateIncidentResidual({
    symbol: "DOGEUSDT",
    price: "0.05719",
    keepQuantity: 1,
    orderQuantity: "400",
    portfolio,
    recoveryLedger,
    incidentMarketMetadata: metadata,
    lastBuyPrice: "0.0569",
  })
  assert.equal(decision.actions.some((action) => action.side === "SELL"), false)
  assert.equal(decision.inventoryDisposition.status, "EXCHANGE_CONSTRAINED_DUST")
  assert.equal(decision.inventoryDisposition.quantity, "1.8")
  assert.equal(decision.inventoryDisposition.reason, "MIN_NOTIONAL")
  const completion = evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.quantity.amount,
    keepQuantity: "1",
    minProfit: "0.01",
    inventoryDisposition: decision.inventoryDisposition,
  })
  assert.equal(completion.eligible, true, "Validated fixture dust may complete without a residual SELL.")
  assert.equal(completion.dust.quantity, "1.8")
  assert.equal(completion.freeQuantity, "2.8")
})


test("classifies the incident 0.015 ZRO residual as quantity-step dust with explicit filter test fixtures", () => {
  const {
    portfolio,
    recoveryLedger,
    metadata
  } = createZroIncidentResidualScenario()
  const position = portfolio.getPosition({ symbol: "ZROUSDT" })
  const decision = evaluateIncidentResidual({
    symbol: "ZROUSDT",
    price: "1.092",
    keepQuantity: 0.01,
    orderQuantity: "5",
    portfolio,
    recoveryLedger,
    incidentMarketMetadata: metadata,
    lastBuyPrice: "1.084",
  })
  assert.equal(decision.actions.some((action) => action.side === "SELL"), false)
  assert.equal(decision.inventoryDisposition.status, "EXCHANGE_CONSTRAINED_DUST")
  assert.equal(decision.inventoryDisposition.quantity, "0.005")
  assert.equal(decision.inventoryDisposition.reason, "QUANTITY_INCREMENT")
  const completion = evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.quantity.amount,
    keepQuantity: "0.01",
    minProfit: "0.01",
    inventoryDisposition: decision.inventoryDisposition,
  })
  assert.equal(completion.eligible, true, "Validated fixture dust may complete without a residual SELL.")
  assert.equal(completion.dust.quantity, "0.005")
  assert.equal(completion.freeQuantity, "0.015")
})

    

