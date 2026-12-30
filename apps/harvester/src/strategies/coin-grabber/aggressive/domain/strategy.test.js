import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import test from "node:test"
import assert from "node:assert/strict"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { evaluateAggressiveStrategy } from "./strategy.js"
import {
  applyAggressiveInventoryFill,
  createAggressiveInventoryBasisLedger,
} from "./inventory-basis.js"

const marketPrice = {
  symbol: "BTCUSDT",
  price: "65000.12",
  timestamp: 123,
}
const baseAsset = new Asset({
  id: "asset:BTC",
  code: "BTC",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset,
  quoteAsset,
})
const buyFill = new Fill({
  tradeId: "trade-1",
  brokerOrderId: "order-1",
  market,
  side: "BUY",
  price: new Money({
    amount: "10",
    asset: quoteAsset,
  }),
  quantity: new Quantity({
    amount: "0.5",
    asset: baseAsset,
  }),
  quoteQuantity: new Money({
    amount: "5",
    asset: quoteAsset,
  }),
  commissions: [],
  commissionStatus: "COMPLETE",
})

function createPartiallySoldAggressiveInventory() {
  const sellFill = new Fill({
    tradeId: "trade-2",
    brokerOrderId: "order-2",
    market,
    side: "SELL",
    price: new Money({
      amount: "20",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "0.3",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "6",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const { portfolio: portfolioAfterBuy } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const { portfolio } = portfolioAfterBuy.applyFill({
    fill: sellFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const initialLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: initialLedger,
    fill: sellFill,
    allocations: [{
      buyFillId: buyFill.id,
      baseDebit: "0.3",
      netQuoteProceeds: "6",
    }],
  }).ledger
  return {
    portfolio,
    inventoryBasisLedger,
  }
}

test("is the active Aggressive policy and blocks unsafe initial grid assumptions", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      orderQuantity: "0.01",
    
    },
    portfolio: new Portfolio(),
  })
  assert.equal(decision.strategy, "AGGRESSIVE")
  assert.equal(decision.action, "NO_ACTION")
  assert.deepEqual(decision.blockers, ["AGGRESSIVE_GRID_STATE_REQUIRED"])
})

test("exposes the current Position and requires complete SELL plan inputs", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
    },
    portfolio,
  })
  assert.equal(decision.action, "NO_ACTION")
  assert.equal(decision.position.baseQuantity.amount, "0.5")
  assert.ok(decision.blockers.includes("AGGRESSIVE_SELL_PLAN_INPUTS_REQUIRED"))
})

test("treats zero active quantity with retained free inventory as no active Position", () => {
  const portfolioWithFreeInventory = new Portfolio()
    .applyFill({
      fill: buyFill,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    })
    .portfolio
    .allocateFreeQuantity({
      marketId: market.id,
      quantity: "0.5",
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    })

  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      orderQuantity: "0.01",
    
    },
    portfolio: portfolioWithFreeInventory,
  })

  assert.equal(decision.action, "NO_ACTION")
  assert.equal(decision.position.baseQuantity.amount, "0")
  assert.equal(decision.position.freeBaseQuantity.amount, "0.5")
  assert.deepEqual(decision.blockers, ["AGGRESSIVE_GRID_STATE_REQUIRED"])
})

test("uses exact decimal active-quantity comparison for Aggressive inventory gating", () => {
  const zeroQuantityPosition = new Portfolio()
    .applyFill({
      fill: buyFill,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    })
    .portfolio
    .allocateFreeQuantity({
      marketId: market.id,
      quantity: "0.5",
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    })
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
    },
    portfolio: zeroQuantityPosition,
  })

  assert.equal(decision.position.baseQuantity.amount, "0")
  assert.ok(!decision.blockers.includes("SELL_PRICE_FORMULA_UNRESOLVED"))
  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_STATE_REQUIRED"))
})

test("does not attribute Conservative inventory to the Aggressive strategy", () => {
  const { portfolio: conservativePortfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
    },
    portfolio: conservativePortfolio,
  })

  assert.equal(decision.position, undefined)
  assert.deepEqual(decision.blockers, ["AGGRESSIVE_GRID_STATE_REQUIRED"])
})

test("resolves recovery mode from reconciled per-BUY cost basis", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "9",
    
    },
    portfolio,
    inventoryBasisLedger,
  })

  assert.equal(decision.mode, "RECOVERY",
    "active BUY cost basis of 5 must exceed half of the 9-unit investment budget")
  assert.equal(decision.modeThreshold, "4.5")
  assert.equal(decision.activeBuyCostBasis, "5")
  assert.equal(decision.activeBaseQuantity, "0.5")
  assert.equal(decision.enteredRecovery, true)
})

test("exposes a per-BUY fee-aware SELL plan while keeping execution blocked", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
  })

  assert.equal(decision.mode, "GRID",
    "current active basis below the strict recovery threshold must remain in grid mode")
  assert.equal(decision.sellPlans.length, 1)
  assert.equal(decision.sellPlans[0].buyFillId, buyFill.id)
  assert.equal(decision.sellPlans[0].quantity, "0.5")
  assert.equal(decision.sellPlans[0].price, "12")
  assert.equal(decision.sellPlans[0].requiredNetProceeds, "6")
  assert.ok(!decision.blockers.includes("AGGRESSIVE_SELL_EXECUTION_NOT_IMPLEMENTED"))
  assert.ok(!decision.blockers.includes("MAX_PRICE_DROP_FORMULA_UNRESOLVED"))
  assert.ok(!decision.blockers.includes("SELL_PRICE_FORMULA_UNRESOLVED"))
})

test("uses the current market price for remaining lot quantity after confirmed proceeds meet its target", () => {
  const {
    portfolio,
    inventoryBasisLedger,
  } = createPartiallySoldAggressiveInventory()
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
  })
  assert.equal(decision.sellPlans[0].quantity, "0.2")
  assert.equal(decision.sellPlans[0].requiredNetProceeds, "0")
  assert.equal(decision.sellPlans[0].price, "65000.12")
})

test("fails closed when the per-BUY basis ledger does not reconcile to Portfolio quantity", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "100",
    
    },
    portfolio,
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
  })

  assert.ok(decision.blockers.includes("AGGRESSIVE_INVENTORY_BASIS_RECONCILIATION_REQUIRED"))
  assert.equal(decision.mode, undefined)
})

test("keeps recovery sticky without authoritative completion", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "100",
    
    },
    portfolio: new Portfolio(),
    currentMode: "RECOVERY",
    recoveryCycleCompleted: false,
  })

  assert.equal(decision.mode, "RECOVERY")
  assert.equal(decision.resumedGrid, false)
})

test("exposes one consolidated recovery SELL plan instead of per-BUY grid SELLs", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "9",
      minProfit: "1",
      keepQuantity: 0,
    
    },
    portfolio,
    inventoryBasisLedger,
    currentMode: "RECOVERY",
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
  })

  assert.equal(decision.mode, "RECOVERY")
  assert.deepEqual(decision.recoverySellPlan, {
    quantity: "0.5",
    price: "12",
    requiredNetProceeds: "6",
  })
  assert.equal(decision.sellPlans, undefined,
    "recovery must replace individual grid SELL plans with one consolidated plan")
  assert.ok(decision.blockers.includes("AGGRESSIVE_RECOVERY_SELL_EXECUTION_NOT_IMPLEMENTED"))
  assert.ok(!decision.blockers.includes("MAX_PRICE_DROP_FORMULA_UNRESOLVED"))
})

test("blocks a recovery SELL whose reserved quantity rounds to exchange dust", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "9",
      minProfit: "1",
      keepQuantity: 0.5,
    
    },
    portfolio,
    inventoryBasisLedger,
    currentMode: "RECOVERY",
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
  })

  assert.equal(decision.recoverySellPlan.quantity, "0")
  assert.ok(decision.blockers.includes("AGGRESSIVE_RECOVERY_SELL_DUST_REQUIRES_COMPLETION"))
})

test("requires a Portfolio input", () => {
  assert.throws(
    () => evaluateAggressiveStrategy({
      marketPrice,
      pairConfig: {
        fees: {
          makerRate: "0",
          takerRate: "0",
        },
      },
      portfolio: {},
    }),
    /requires a Portfolio/,
  )
})

test("exposes GRID BUY plans using the configured priceStepPercent while keeping broker execution blocked", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
      investmentLimit: "2000",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
      gridDepth: 3,
      minProfit: "1",
    
    },
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "0",
      reservationStateComplete: true,
      occupiedLevels: [],
    },
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.001",
      minQuantity: "0.001",
      minNotional: "10",
    },
  })

  assert.equal(decision.action, "NO_ACTION")
  assert.equal(decision.mode, "GRID")
  assert.deepEqual(decision.buyPlans.map((plan) => plan.level), [1, 2, 3])
  assert.equal(decision.buyPlans[0].price, "64675")
  assert.equal(decision.buyPlans[0].quantity, "0.01")
  assert.equal(decision.buyPlanSummary.totalReservedQuote, "1932.4305")
  assert.ok(decision.blockers.includes("AGGRESSIVE_BUY_EXECUTION_NOT_IMPLEMENTED"))
  assert.ok(!decision.blockers.includes("PRICE_STEP_PERCENTAGE_FORMULA_UNRESOLVED"))
})

test("fails closed when the persisted grid reservation state is uncertain", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
      investmentLimit: "2000",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
      gridDepth: 3,
      minProfit: "1",
    
    },
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "0",
      reservationStateComplete: false,
      occupiedLevels: [],
    },
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.001",
      minQuantity: "0.001",
      minNotional: "10",
    },
  })

  assert.equal(decision.action, "NO_ACTION")
  assert.deepEqual(decision.buyPlans, [])
  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_RESERVATION_STATE_UNCERTAIN"))
})

test("rejects missing market price and pair configuration", () => {
  assert.throws(() => evaluateAggressiveStrategy({
    marketPrice: null,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
    },
    portfolio: new Portfolio(),
  }), /marketPrice/)
  assert.throws(() => evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: null,
    portfolio: new Portfolio(),
  }), /pairConfig/)
})

test("fails closed when inventory lacks a market identity or basis ledger", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const missingMarket = evaluateAggressiveStrategy({
    marketPrice,
    marketId: "",
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
  })
  assert.ok(missingMarket.blockers.includes("AGGRESSIVE_MARKET_ID_REQUIRED"))

  const missingBasis = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
  })
  assert.ok(missingBasis.blockers.includes("AGGRESSIVE_INVENTORY_BASIS_REQUIRED"))
})

test("blocks GRID planning when existing priceStepPercent configuration is missing", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
      investmentLimit: "2000",
      orderQuantity: "0.01",
    
    },
    portfolio: new Portfolio(),
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "0",
      reservationStateComplete: true,
      occupiedLevels: [],
    },
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.001",
      minQuantity: "0.001",
      minNotional: "10",
    },
  })
  assert.deepEqual(decision.buyPlans, [])
  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_CONFIGURATION_REQUIRED"))
})

test("blocks GRID planning when configured fee estimates are missing", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      investmentLimit: "2000",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
    
    },
    portfolio: new Portfolio(),
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "0",
      reservationStateComplete: true,
      occupiedLevels: [],
    },
  })
  assert.deepEqual(decision.buyPlans, [])
  assert.ok(decision.blockers.includes("AGGRESSIVE_FEE_CONFIGURATION_REQUIRED"))
})


test("blocks GRID planning when authoritative exchange market rules are missing", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      investmentLimit: "2000",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
      gridDepth: 3,
      fees: {
        makerRate: "0.001",
        takerRate: "0.001",
      },
    
    },
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "0",
      reservationStateComplete: true,
      occupiedLevels: [],
    },
  })

  assert.deepEqual(decision.buyPlans, [],
    "Grid planning must remain empty without authoritative exchange market rules.")
  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_MARKET_RULES_REQUIRED"),
    "Missing market rules must remain distinguishable from missing fee estimates.")
})

test("blocks per-BUY SELL dust instead of exposing a zero-quantity executable plan", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "1",
    },
  })
  assert.equal(decision.sellPlans[0].quantity, "0")
  assert.ok(decision.blockers.includes("AGGRESSIVE_SELL_DUST_REQUIRES_COMPLETION"))
})

test("keeps RECOVERY blocked when Portfolio inventory is empty", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "100",
      minProfit: "1",
    
    },
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    marketId: "BTCUSDT",
    currentMode: "RECOVERY",
    recoveryCycleCompleted: false,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
  })
  assert.equal(decision.mode, "RECOVERY")
  assert.ok(decision.blockers.includes("AGGRESSIVE_RECOVERY_INVENTORY_EMPTY"))
})


test("does not plan a duplicate GC grid SELL for a lot with an active originating-lot order", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
    activeSellOrders: [{
      purpose: "GRID_SELL",
      inventoryLotId: buyFill.id,
      remainingQuantity: new Quantity({
        amount: "0.5",
        asset: baseAsset,
      }),
      limitPrice: new Money({
        amount: "12",
        asset: quoteAsset,
      }),
    }],
  })

  assert.deepEqual(decision.sellPlans, [])
  assert.deepEqual(decision.sellCoverage, [{
    buyFillId: buyFill.id,
    lotRemainingBaseQuantity: "0.5",
    orderRemainingQuantity: "0.5",
    orderLimitPrice: "12",
    requiredQuantity: "0.5",
    requiredPrice: "12",
  }], "GC must publish the exact lot, order and fee-adjusted coverage facts used to accept the active SELL.")
  assert.ok(!decision.blockers.includes("AGGRESSIVE_SELL_EXECUTION_NOT_IMPLEMENTED"))
})

test("blocks GC grid SELL planning when an active SELL lacks originating-lot ownership", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
    activeSellOrders: [{
      purpose: "GRID_SELL",
    }],
  })

  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_SELL_ORDER_ALLOCATION_REQUIRED"))
  assert.deepEqual(decision.sellPlans, undefined)
})


test("blocks an active GC grid SELL whose remaining quantity no longer covers its originating lot", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
    activeSellOrders: [{
      purpose: "GRID_SELL",
      inventoryLotId: buyFill.id,
      remainingQuantity: new Quantity({
        amount: "0.4",
        asset: baseAsset,
      }),
      limitPrice: new Money({
        amount: "12",
        asset: quoteAsset,
      }),
    }],
  })

  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_SELL_COVERAGE_RECONCILIATION_REQUIRED"),
    "An undersized active SELL must not be accepted as full coverage of its originating BUY lot.")
  assert.equal(decision.sellPlans, undefined,
    "The evaluator must not submit a replacement SELL until the existing order is authoritatively canceled and reconciled.")
})

test("blocks an active GC grid SELL whose limit price no longer meets the lot's net-profit requirement", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
    activeSellOrders: [{
      purpose: "GRID_SELL",
      inventoryLotId: buyFill.id,
      remainingQuantity: new Quantity({
        amount: "0.5",
        asset: baseAsset,
      }),
      limitPrice: new Money({
        amount: "11.99",
        asset: quoteAsset,
      }),
    }],
  })

  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_SELL_COVERAGE_RECONCILIATION_REQUIRED"),
    "An active SELL below the required net-profit price must not count as safe lot coverage.")
  assert.equal(decision.sellPlans, undefined,
    "A financially insufficient SELL must block replacement until its cancellation and fills are reconciled.")
})

    
test("explains the actual blocker for every no-action aggressive decision", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "2000",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
    
    },
    portfolio: new Portfolio(),
  })

  assert.match(decision.reason, /grid state/i,
    "A no-action Aggressive decision must explain that its grid state is unavailable.")
  assert.match(decision.reason, /^REASON: /)
  assert.equal(decision.reasonCode, "AGGRESSIVE_GRID_STATE_REQUIRED",
    "The stable blocker identity must remain separate from the human-readable reason.")
})


test("blocks malformed active grid SELL quantity facts instead of treating the lot as covered", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
    activeSellOrders: [{
      purpose: "GRID_SELL",
      inventoryLotId: buyFill.id,
      remainingQuantity: { amount: 0.5 },
      limitPrice: new Money({
        amount: "12",
        asset: quoteAsset,
      }),
    }],
  })

  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_SELL_COVERAGE_RECONCILIATION_REQUIRED"))
  assert.equal(decision.sellPlans, undefined)
})

test("blocks duplicate active grid SELL coverage for one originating BUY lot", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const activeOrder = {
    purpose: "GRID_SELL",
    inventoryLotId: buyFill.id,
    remainingQuantity: new Quantity({
      amount: "0.5",
      asset: baseAsset,
    }),
    limitPrice: new Money({
      amount: "12",
      asset: quoteAsset,
    }),
  }
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
    activeSellOrders: [activeOrder, activeOrder],
  })

  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_SELL_COVERAGE_CONFLICT"))
  assert.equal(decision.sellPlans, undefined)
})

test("blocks active grid SELL orders whose originating BUY lot is absent", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
    activeSellOrders: [{
      purpose: "GRID_SELL",
      inventoryLotId: "missing-originating-buy-fill",
      remainingQuantity: new Quantity({
        amount: "0.5",
        asset: baseAsset,
      }),
      limitPrice: new Money({
        amount: "12",
        asset: quoteAsset,
      }),
    }],
  })

  assert.ok(decision.blockers.includes("AGGRESSIVE_GRID_SELL_ORDER_ORIGINATING_LOT_MISSING"))
  assert.equal(decision.sellPlans, undefined)
})

test("explains ready Aggressive SELL plans separately from skipped occupied BUY levels", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "20",
      minProfit: "1",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
      gridDepth: 3,
    
    },
    portfolio,
    inventoryBasisLedger,
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "0",
      reservationStateComplete: true,
      occupiedLevels: [1, 2, 3],
    },
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
      minQuantity: "0.01",
      minNotional: "10",
    },
  })

  assert.equal(decision.reasonCode, "ORDER_PLANS_READY")
  assert.match(decision.reason, /Order plans are ready/)
  assert.equal(decision.sellPlans.length, 1)
})

test("explains an Aggressive no-plan decision when all grid levels are occupied", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "100",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
      gridDepth: 3,
    
    },
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "0",
      reservationStateComplete: true,
      occupiedLevels: [1, 2, 3],
    },
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
      minQuantity: "0.01",
      minNotional: "10",
    },
  })

  assert.equal(decision.reasonCode, "NO_EXECUTABLE_INTENT")
  assert.match(decision.reason, /all candidate grid levels already have owned BUY orders/)
})

test("explains an Aggressive no-plan decision when no grid budget remains", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      fees: {
        makerRate: "0",
        takerRate: "0",
      },
      investmentLimit: "100",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
      gridDepth: 3,
    
    },
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "100",
      reservationStateComplete: true,
      occupiedLevels: [],
    },
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
      minQuantity: "0.01",
      minNotional: "10",
    },
  })

  assert.equal(decision.reasonCode, "NO_EXECUTABLE_INTENT")
  assert.match(decision.reason, /no uncovered grid level or sellable inventory/)
})


test("reserves the higher configured maker/taker rate for ordinary LIMIT grid BUYs", () => {
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      investmentLimit: "2000",
      orderQuantity: "0.01",
      priceStepPercent: "0.5",
      gridDepth: 3,
      minProfit: "1",
      fees: {
        makerRate: "0.0001",
        takerRate: "0.002",
      },
    
    },
    portfolio: new Portfolio(),
    inventoryBasisLedger: createAggressiveInventoryBasisLedger(),
    gridState: {
      gridAnchorPrice: "65000",
      reservedQuote: "0",
      reservationStateComplete: true,
      occupiedLevels: [],
    },
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.001",
      minQuantity: "0.001",
      minNotional: "10",
    },
  })

  assert.deepEqual(
    decision.buyPlans.map((plan) => plan.level),
    [1, 2, 3],
    "valid standardized fee configuration must permit all three eligible grid levels",
  )
  assert.equal(
    decision.buyPlanSummary.totalReservedQuote,
    "1934.361",
    "LIMIT BUY quote reservations must use the higher 0.2% taker estimate, not the lower 0.01% maker estimate",
  )
})

test("reserves the higher configured maker/taker rate for ordinary LIMIT grid SELLs", () => {
  const { portfolio } = new Portfolio().applyFill({
    fill: buyFill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryBasisLedger = applyAggressiveInventoryFill({
    ledger: createAggressiveInventoryBasisLedger(),
    fill: buyFill,
  }).ledger
  const decision = evaluateAggressiveStrategy({
    marketPrice,
    pairConfig: {
      investmentLimit: "20",
      orderQuantity: "0.01",
      minProfit: "1",
      fees: {
        makerRate: "0.0001",
        takerRate: "0.002",
      },
    
    },
    portfolio,
    inventoryBasisLedger,
    marketRules: {
      priceTickSize: "0.01",
      quantityStepSize: "0.01",
    },
  })

  assert.equal(
    decision.sellPlans[0].price,
    "12.03",
    "LIMIT SELL profitability must reserve the higher 0.2% taker estimate so net proceeds still meet the configured profit target",
  )
})
