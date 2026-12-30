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

test("uses the market-specific minimum profit when planning its recovery SELL", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig: { ...pairConfig,
minProfit: 0.1 },
    settings: {},
    portfolio,
    recoveryLedger,
    marketMetadata,
    lastBuyPrice: "0.1",
  })

  assert.equal(
    decision.actions.find((action) => action.side === "SELL")?.price,
    "0.103",
    "A 0.1 quote-unit threshold must produce a higher recovery price than the unrelated global 0.01 threshold.",
  )
})



test("reserves the higher takerPercent for recovery SELL planning when taker is more expensive", () => {
  const {
    portfolio,
    recoveryLedger
  } = makeBoughtState()
  const decision = evaluateConservativeStrategy({
    marketPrice,
    pairConfig: {
      ...pairConfig,
      fees: {
        makerRate: "0.001",
        takerRate: "0.002"
      },
    },
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata: {
      ...marketMetadata,
      orderType: "LIMIT",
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

  const sell = decision.actions.find((action) => action.side === "SELL")
  assert.equal(sell.type, "LIMIT")
  assert.equal(sell.quantity, "98.8")
  assert.equal(sell.price, "0.102")
})



test("classifies residual quantity below MIN_NOTIONAL instead of submitting an invalid SELL", () => {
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
          rule.type === "QUANTITY_INCREMENT" || rule.type === "MIN_QUANTITY"
            ? { ...rule,
value: { amount: "0.1" } }
            : rule,
        ),
      },
    },
    lastBuyPrice: "0.1",
  })

  assert.equal(decision.actions.some((action) => action.side === "SELL"), false, "The DOGE residual below MIN_NOTIONAL must not produce another SELL order.")
  assert.equal(decision.inventoryDisposition.status, "EXCHANGE_CONSTRAINED_DUST", "The DOGE residual must be classified as exchange-constrained dust.")
  assert.equal(decision.inventoryDisposition.reason, "MIN_NOTIONAL", "The DOGE dust blocker must identify the minimum-notional filter.")
  assert.equal(decision.inventoryDisposition.quantity, "1")
  assert.equal(decision.inventoryDisposition.evaluatedNotional, "0.1")
})



test("rejects a RecoveryLedger belonging to a different market", () => {
  const otherMarket = new Market({
    venue: "binance",
    symbol: "DOGEUSDC",
    baseAsset,
    quoteAsset: new Asset({ id: "asset:USDC",
code: "USDC" }),
  })
  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market: otherMarket }),
    marketMetadata,
  }), /RecoveryLedger market does not match/)
})



test("caps residual SELL quantity at MAX_NOTIONAL and leaves the rest for sell-through", () => {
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
          { type: "MAX_NOTIONAL",
status: "SUPPORTED",
value: { amount: "0.06" } },
        ],
      },
    },
    lastBuyPrice: "0.1",
  })

  const sell = decision.actions.find((action) => action.side === "SELL")
  assert.equal(sell.quantity, "0.6")
  assert.equal(sell.price, "0.1", "The exchange-filter constrained residual SELL must retain its exact admissible price.")
  assert.equal(sell.quantity, "0.6", "At the exact 0.06 USDT MAX_NOTIONAL boundary and a 0.1 USDT price, the residual SELL must be capped at 0.6 DOGE.")
})



test("fails closed when Position.spent and RecoveryLedger buyCost diverge", () => {
  const { portfolio } = makeBoughtState()
  const recoveryLedger = {
    market,
    buyCost: "9.99",
    netSellProceeds: "0",
  }

  assert.throws(() => evaluateConservativeStrategy({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    recoveryLedger,
    marketMetadata,
  }), /Position.spent and legacy RecoveryLedger cost mirror diverged/)
})



test("rejects a negative remaining quantity on an active recovery SELL", () => {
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
      remainingQuantity: {
        amount: "-1",
      },
    }],
  }), /remainingQuantity cannot be negative/)
})


function createDogeIncidentResidualScenario() {
  const incidentBaseAsset = new Asset({
    id: "asset:DOGE",
    code: "DOGE",
  })
  const incidentMarket = new Market({
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAsset: incidentBaseAsset,
    quoteAsset,
  })
  const metadata = createDustMarketMetadata({
    market: incidentMarket,
    priceIncrement: "0.00001",
    quantityIncrement: "1",
    minQuantity: "1",
    minNotional: "5",
  })
  let state = {
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market: incidentMarket }),
  }
  for (const [tradeId, price, quote] of [
    ["incident-doge-buy-1", "0.05696", "22.784"],
    ["incident-doge-buy-2", "0.05693", "22.772"],
    ["incident-doge-buy-3", "0.0569", "22.76"],
  ]) {
    state = applyDustFill({
      state,
      market: incidentMarket,
      baseAsset: incidentBaseAsset,
      side: "BUY",
      tradeId,
      brokerOrderId: tradeId,
      price,
      quantity: "400",
      quoteQuantity: quote,
      commissionAmount: "0.4",
      commissionAsset: incidentBaseAsset,
    })
  }
  state = applyDustFill({
    state,
    market: incidentMarket,
    baseAsset: incidentBaseAsset,
    side: "SELL",
    tradeId: "incident-doge-sell",
    brokerOrderId: "incident-doge-sell-order",
    price: "0.05719",
    quantity: "1196",
    quoteQuantity: "68.39924",
    commissionAmount: "0.06839924",
    commissionAsset: quoteAsset,
  })
  return {
    ...state,
    metadata,
    market: incidentMarket,
  }
}

function createZroIncidentResidualScenario({
  quantityIncrement = "0.01",
  minQuantity = "0.01",
  minNotional = "5",
} = {}) {
  const incidentBaseAsset = new Asset({
    id: "asset:ZRO",
    code: "ZRO",
  })
  const incidentMarket = new Market({
    venue: "binance",
    symbol: "ZROUSDT",
    baseAsset: incidentBaseAsset,
    quoteAsset,
  })
  const metadata = createDustMarketMetadata({
    market: incidentMarket,
    priceIncrement: "0.001",
    quantityIncrement,
    minQuantity,
    minNotional,
  })
  let state = {
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market: incidentMarket }),
  }
  state = applyDustFill({
    state,
    market: incidentMarket,
    baseAsset: incidentBaseAsset,
    side: "BUY",
    tradeId: "incident-zro-buy",
    brokerOrderId: "incident-zro-buy-order",
    price: "1.084",
    quantity: "5",
    quoteQuantity: "5.42",
    commissionAmount: "0.005",
    commissionAsset: incidentBaseAsset,
  })
  state = applyDustFill({
    state,
    market: incidentMarket,
    baseAsset: incidentBaseAsset,
    side: "SELL",
    tradeId: "incident-zro-sell",
    brokerOrderId: "incident-zro-sell-order",
    price: "1.092",
    quantity: "4.98",
    quoteQuantity: "5.43816",
    commissionAmount: "0.00543816",
    commissionAsset: quoteAsset,
  })
  return {
    ...state,
    metadata,
    market: incidentMarket,
  }
}

function evaluateIncidentResidual({
  symbol,
  price,
  keepQuantity,
  orderQuantity,
  portfolio,
  recoveryLedger,
  incidentMarketMetadata,
  lastBuyPrice,
} = {}) {
  return evaluateConservativeStrategy({
    marketPrice: {
      symbol,
      price,
      timestamp: 100,
    },
    pairConfig: {
      priceStepPercent: 0.05,
      orderQuantity,
      keepQuantity,
      minProfit: 0.01,
      fees: {
        makerRate: "0.001",
        takerRate: "0.001"
      },
    },
    settings: {},
    portfolio,
    recoveryLedger,
    marketMetadata: incidentMarketMetadata,
    lastBuyPrice,
  })
}

function evaluateDogeIncidentResidualAtFilters({
  quantityIncrement,
  minQuantity,
  minNotional
} = {}) {
  const {
    portfolio,
    recoveryLedger,
    metadata
  } = createDogeIncidentResidualScenario()
  const incidentMarketMetadata = {
    ...metadata,
    tradingRules: {
      constraints: metadata.tradingRules.constraints.map((rule) => {
        if (rule.type === "QUANTITY_INCREMENT") {
          return { ...rule,
            value: { amount: quantityIncrement } }
        }
        if (rule.type === "MIN_QUANTITY") {
          return { ...rule,
            value: { amount: minQuantity } }
        }
        if (rule.type === "MIN_NOTIONAL") {
          return { ...rule,
            value: { amount: minNotional } }
        }
        return rule
      }),
    },
  }
  return evaluateIncidentResidual({
    symbol: "DOGEUSDT",
    price: "0.05719",
    keepQuantity: 1,
    orderQuantity: "400",
    portfolio,
    recoveryLedger,
    incidentMarketMetadata,
    lastBuyPrice: "0.0569",
  })
}



