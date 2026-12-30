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

test("creates the initial BUY below last traded price and rounds down to tick", () => {
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio: new Portfolio(),
    marketMetadata,
  })
  assert.equal(decision.strategy, "CONSERVATIVE")
  assert.equal(decision.action, "PLACE_ORDERS")
  assert.deepEqual(decision.actions, [{
    side: "BUY",
    type: "LIMIT_MAKER",
    price: "0.099",
    quantity: "100",
    reason: "INITIAL_BUY",
  }])
})



test("blocks the next BUY while an acknowledged recovery SELL remains open", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()

  for (const status of ["OPEN", "PARTIALLY_FILLED"]) {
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
        brokerOrderId: "broker-sell-1",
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
      `An acknowledged ${status} recovery SELL must not release the BUY gate before cycle completion.`,
    )
    assert.equal(
      decision.action,
      "NO_ACTION",
      `The strategy must wait for full recovery-cycle completion; current SELL status: ${status}`,
    )
  }
})

test("keeps the partial BUY active while continuing recovery SELL planning", () => {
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
    activeOrders: [{
      market,
      side: "BUY",
      status: "PARTIALLY_FILLED",
    }],
    lastBuyPrice: "0.1",
  })
  assert.equal(decision.actions.some((action) => action.side === "SELL"), true)
  assert.equal(decision.actions.some((action) => action.side === "BUY"), false)
})

function assertInvestmentCapScenario({ investment }) {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig: {
      ...pairConfig,
      investment,
    },
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata,
    lastBuyPrice: "0.1",
  })
  const expectedRecoverySell = {
    side: "SELL",
    purpose: "RECOVERY_SELL",
    type: "LIMIT_MAKER",
    price: "0.102",
    quantity: "99",
    reason: "RECOVER_INVESTED_CAPITAL_AND_MIN_PROFIT",
    requiredNetProceeds: "10.01",
  }
  assert.deepEqual(
    decision.actions,
    [expectedRecoverySell],
    "Investment limits must not make a new BUY eligible while the recovery Position remains active.",
  )
  assert.equal(decision.action, "PLACE_ORDERS")
}


test("classifies residual quantity below the exchange quantity step instead of submitting an invalid SELL", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeProfitableResidualState({ soldQuantity: "98.95",
quoteQuantity: "10.8845" })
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
          rule.type === "QUANTITY_INCREMENT"
            ? { ...rule,
value: { amount: "0.1" } }
            : rule,
        ),
      },
    },
    lastBuyPrice: "0.1",
  })

  assert.equal(decision.actions.some((action) => action.side === "SELL"), false, "The DOGE residual below MIN_NOTIONAL must not produce another SELL order.")
  assert.deepEqual(decision.inventoryDisposition, {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: "0.05",
    reason: "QUANTITY_INCREMENT",
    quantityStepSize: "0.1",
    evaluatedQuantity: "0",
    evaluatedPrice: "0.1",
    evaluatedNotional: "0.005",
  })
})


test("does not create a duplicate residual SELL while one is active", () => {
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
            includeMinQuantity: false,
          })
        ),
      },
    },
    activeOrders: [{
      market,
      side: "SELL",
      status: "OPEN",
      remainingQuantity: new Quantity({
          amount: "0.5",
          asset: baseAsset,
        }),
    }],
    lastBuyPrice: "0.1",
  })

  assert.equal(decision.actions.some((action) => action.side === "SELL"), false, "The ZRO residual below MIN_NOTIONAL must not produce another SELL order.")
})


test("defers a BUY below MIN_QUANTITY without emitting an invalid order", () => {
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig: { ...pairConfig,
orderQuantity: 0.5 },
    settings,
    portfolio: new Portfolio(),
    marketMetadata: {
      ...marketMetadata,
      tradingRules: {
        constraints: marketMetadata.tradingRules.constraints.map((rule) =>
          rule.type === "QUANTITY_INCREMENT"
            ? { ...rule,
value: { amount: "0.1" } }
            : rule,
        ),
      },
    },
  })

  assert.deepEqual(decision.actions, [])
  assert.equal(decision.buyDisposition.reason, "MIN_QUANTITY")
  assert.equal(decision.buyDisposition.quantity, "0.5")
})


test("caps residual SELL quantity at MAX_QUANTITY and leaves the rest for sell-through", () => {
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
        constraints: [
          ...marketMetadata.tradingRules.constraints.map((rule) =>
            withExchangeRuleOverrides({
              rule,
              quantityIncrement: "0.1",
              minimumNotional: "0.05",
            })
          ),
          { type: "MAX_QUANTITY",
status: "SUPPORTED",
value: { amount: "0.5" } },
        ],
      },
    },
    lastBuyPrice: "0.1",
  })

  const sell = decision.actions.find((action) => action.side === "SELL")
  assert.equal(sell.quantity, "0.5")
  assert.equal(sell.price, "0.1")
})


test("keeps recovery SELL eligible without evaluating a new BUY above MAX_QUANTITY", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig: { ...pairConfig,
orderQuantity: 100 },
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata: {
      ...marketMetadata,
      tradingRules: {
        constraints: [
          ...marketMetadata.tradingRules.constraints,
          { type: "MAX_QUANTITY",
status: "SUPPORTED",
value: { amount: "50" } },
        ],
      },
    },
    lastBuyPrice: "0.1",
  })

  assert.deepEqual(
    decision.actions.map(({ side }) => side),
    ["SELL"],
    "The active recovery cycle must block a new BUY before MAX_QUANTITY sizing is considered.",
  )
})


test("reconciles actual ZRO fills and keeps the 0.04 excess as MIN_NOTIONAL dust", () => {
  const {
    portfolio,
    recoveryLedger,
    metadata,
    market: dustMarket
  } = createZroDustScenario()
  const position = portfolio.getPosition({ symbol: "ZROUSDT" })
  assert.equal(position.quantity.amount, "0.05", "After the eight ZRO BUY fills and SELL recovery, active quantity must match the retained strategy position.")
  assert.equal(position.spent.amount, "64.02", "The eight ZRO BUY fills must accumulate their exact quote notional in Position cost basis.")
  assert.equal(recoveryLedger.buyCost, "64.02", "RecoveryLedger must mirror the accumulated quote cost of all eight ZRO BUY fills.")
  assert.equal(recoveryLedger.netSellProceeds, "64.03136454", "RecoveryLedger must accumulate the exact net quote proceeds from the ZRO SELL fills.")

  const completion = evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.quantity.amount,
    keepQuantity: "0.01",
    minProfit: "0.01",
  })
  assert.equal(completion.eligible, false, "Recovery must remain incomplete while exchange-constrained ZRO inventory still requires sell-through.")
  assert.equal(completion.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH", "The ZRO residual must be classified for sell-through rather than retained as free inventory.")
  assert.equal(completion.freeQuantity, "0", "No ZRO quantity may be allocated to free inventory before sell-through completes.")

  const decision = evaluateConservativeStrategy({
    marketPrice: { symbol: "ZROUSDT",
price: "1.606",
timestamp: 100 },
    pairConfig: {
      priceStepPercent: 0.05,
      orderQuantity: "5",
      keepQuantity: 0.01,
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
    activeOrders: [{ market: dustMarket,
side: "BUY",
status: "OPEN" }],
  })
  assert.equal(decision.actions.some((action) => action.side === "SELL"), false)
  assert.equal(decision.inventoryDisposition.status, "EXCHANGE_CONSTRAINED_DUST", "The ZRO residual must be classified as exchange-constrained dust.")
  assert.equal(decision.inventoryDisposition.reason, "MIN_NOTIONAL", "The ZRO dust blocker must identify the minimum-notional filter.")
  assert.equal(decision.inventoryDisposition.quantity, "0.04", "The full ZRO residual quantity must be retained in the dust disposition.")
  assert.equal(decision.inventoryDisposition.evaluatedQuantity, "0.03", "The ZRO quantity evaluated for the exchange filter must remain independently exact.")
  assert.equal(decision.inventoryDisposition.evaluatedNotional, "0.04818", "The ZRO evaluated notional must match the exact residual quantity and current price.")
})

function createAdaResidualState({
  adaMarket,
  adaBaseAsset
}) {
  let state = {
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market: adaMarket }),
  }
  const fills = [
    {
      side: "BUY",
      tradeId: "ada-buy-738419",
      brokerOrderId: "738419",
      price: "0.1524",
      quantity: "50",
      quoteQuantity: "7.62",
      commissionAmount: "0.05",
      commissionAsset: adaBaseAsset,
    },
    {
      side: "BUY",
      tradeId: "ada-buy-738559",
      brokerOrderId: "738559",
      price: "0.1519",
      quantity: "50",
      quoteQuantity: "7.595",
      commissionAmount: "0.05",
      commissionAsset: adaBaseAsset,
    },
    {
      side: "SELL",
      tradeId: "ada-sell-738736",
      brokerOrderId: "738736",
      price: "0.1531",
      quantity: "99.8",
      quoteQuantity: "15.27938",
      commissionAmount: "0.01527938",
      commissionAsset: quoteAsset,
    },
  ]
  for (const fill of fills) {
    state = applyDustFill({
      state,
      market: adaMarket,
      baseAsset: adaBaseAsset,
      ...fill,
    })
  }
  return state
}

function evaluateAdaResidualState({
  state,
  metadata
}) {
  return evaluateConservativeStrategy({
    marketPrice: {
      symbol: "ADAUSDT",
      price: "0.1531",
      timestamp: 100,
    },
    pairConfig: {
      priceStepPercent: 0.3,
      orderQuantity: "50",
      keepQuantity: 0,
      minProfit: 0.05,
      fees: {
        makerRate: "0.00075",
        takerRate: "0.00075"
      },
    },
    settings: {},
    portfolio: state.portfolio,
    recoveryLedger: state.recoveryLedger,
    marketMetadata: metadata,
    lastBuyPrice: "0.1519",
  })
}

function assertAdaRecoveryCompletionProfitBoundaries({
  state,
  position,
  inventoryDisposition
}) {
  const completionInput = {
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    activeQuantity: position.quantity.amount,
    keepQuantity: "0",
    minProfit: "0.05",
    inventoryDisposition,
  }
  const belowMinimumProfit = evaluateRecoveryCompletion({
    ...completionInput,
    netSellProceeds: state.recoveryLedger.netSellProceeds,
  })
  assert.equal(belowMinimumProfit.realizedNetProfit, "0.04910062")
  assert.equal(belowMinimumProfit.eligible, false)
  assert.equal(belowMinimumProfit.pause, true)
  assert.equal(belowMinimumProfit.reason, "RECOVERY_SELL_FAILED_MIN_PROFIT")
  assert.equal(belowMinimumProfit.freeQuantity, "0")
  assert.equal(belowMinimumProfit.dust?.reason, "MIN_NOTIONAL")

  const atMinimumProfit = evaluateRecoveryCompletion({
    ...completionInput,
    netSellProceeds: "15.265",
  })
  assert.equal(atMinimumProfit.realizedNetProfit, "0.05")
  assert.equal(atMinimumProfit.eligible, true)
  assert.equal(atMinimumProfit.pause, false)
  assert.equal(atMinimumProfit.freeQuantity, "0.1")

  const aboveMinimumProfit = evaluateRecoveryCompletion({
    ...completionInput,
    netSellProceeds: "15.26500001",
  })
  assert.equal(aboveMinimumProfit.realizedNetProfit, "0.05000001")
  assert.equal(aboveMinimumProfit.eligible, true)
  assert.equal(aboveMinimumProfit.pause, false)
  assert.equal(aboveMinimumProfit.freeQuantity, "0.1")
}


test("sells the fee-reserved 0.004 ZRO quantity from the incident 0.015 ZRO residual under explicit sellable test filters", () => {
  const {
    portfolio,
    recoveryLedger,
    metadata
  } = createZroIncidentResidualScenario({
    quantityIncrement: "0.001",
    minQuantity: "0.001",
    minNotional: "0.001",
  })
  const position = portfolio.getPosition({ symbol: "ZROUSDT" })
  assert.equal(position.quantity.amount, "0.015")
  assert.equal(recoveryLedger.realizedNetProfit, "0.01272184")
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
  const sell = decision.actions.find((action) => action.side === "SELL")
  assert.equal(sell?.quantity, "0.004")
  assert.equal(sell?.reason, "SELL_RESIDUAL_INVENTORY_ABOVE_KEEP_QUANTITY")
  assert.equal(decision.actions.some((action) => action.side === "BUY"), false)
  const completion = evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.quantity.amount,
    keepQuantity: "0.01",
    minProfit: "0.01",
  })
  assert.equal(completion.eligible, false)
  assert.equal(completion.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH")
  assert.equal(completion.freeQuantity, "0")
})


test("explains successful actions and no-action decisions with their actual eligibility reason", () => {
  const buyDecision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio: new Portfolio(),
    marketMetadata,
  })
  assert.match(buyDecision.reason, /BUY.*eligible/i,
    "A successful standing BUY must explain why its strategy gates passed.")

  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()
  const sellDecision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata,
    lastBuyPrice: "0.1",
  })
  assert.match(sellDecision.reason, /SELL.*eligible/i,
    "A successful recovery SELL must explain why its strategy gates passed.")

  const waitingDecision = evaluateConservativeStrategy({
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
  assert.match(waitingDecision.reason, /active owned BUY order/i,
    "A no-action decision must identify the active BUY that prevents duplication.")
  for (const decision of [buyDecision, sellDecision, waitingDecision]) {
    assert.match(decision.reason, /^REASON: /)
  }
})

