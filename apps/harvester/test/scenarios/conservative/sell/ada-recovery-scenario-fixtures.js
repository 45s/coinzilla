import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { multiplyDecimal, subtractDecimal } from "@coinzilla/utils"
import { evaluateConservativeStrategy, recordRecoveryCycleCompleted } from "../../../../src/strategies/coin-grabber/conservative/index.js"
import { createConservativePortfolioWorkflow } from "../../../../test-support/conservative-portfolio-workflow.js"

export const BASE_ASSET = new Asset({
  id: "scenario:ADA",
  code: "ADA",
})
export const QUOTE_ASSET = new Asset({
  id: "scenario:USDT",
  code: "USDT",
})
export const MARKET = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset: BASE_ASSET,
  quoteAsset: QUOTE_ASSET,
})
export const PAIR_CONFIG = Object.freeze({
  investmentLimit: "100",
  orderQuantity: "50",
  sellQuantity: 50,
  keepQuantity: 0,
  minProfit: 0.05,
  priceStepPercent: 0.05,
  fees: Object.freeze({
  makerRate: "0.001",
  takerRate: "0.001",
}),
  thirdAssetFeeQuoteValue: "0",
  pricePrecision: 4,
  quantityPrecision: 1,
})
export const MARKET_METADATA = Object.freeze({
  market: MARKET,
  orderType: "LIMIT_MAKER",
  tradingRules: Object.freeze({
    constraints: Object.freeze([
      Object.freeze({
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "0.0001",
        }),
      }),
      Object.freeze({
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "0.1",
        }),
      }),
      Object.freeze({
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "0.1",
        }),
      }),
      Object.freeze({
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "5",
        }),
      }),
    ]),
  }),
})

export function createRunLocalStore() {
  const records = []
  return {
    records,
    append: async (fact) => {
      const record = Object.freeze({
        factId: fact.factId,
        factType: fact.factType,
        data: Object.freeze({
          ...fact.data,
        }),
      })
      records.push(record)
      return {
        ok: true,
        data: {
          durable: true,
          record,
        },
      }
    },
  }
}

export function createWorkflow({ store }) {
  return createConservativePortfolioWorkflow({
    evaluateStrategy: () => ({
      actions: [],
    }),
    logger: {},
    onOperationalStateRecoveryCycleCompleted: ({
      recoveryLedger,
      position,
      sellOrder,
      completion,
      minProfit,
    }) => recordRecoveryCycleCompleted({
      operationalStateStore: store,
      recoveryLedger,
      position,
      sellOrder,
      completion,
      minProfit,
    }),
  })
}

export function createFill({
  tradeId,
  side,
  price,
  quantity,
  quoteQuantity,
  commissionAmount,
  commissionAsset,
  brokerOrderId,
}) {
  return new Fill({
    tradeId,
    brokerOrderId: brokerOrderId ?? `ada-${tradeId}-broker-order`,
    clientOrderId: `ada-${tradeId}-client-order`,
    market: MARKET,
    side,
    price: new Money({
      amount: price,
      asset: QUOTE_ASSET,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: BASE_ASSET,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: QUOTE_ASSET,
    }),
    commissions: [
      new Commission({
        amount: new Money({
          amount: commissionAmount,
          asset: commissionAsset,
        }),
      }),
    ],
    commissionStatus: "COMPLETE",
    executedAt: side === "BUY" ? 1 : 2,
  })
}

export function createBuyFills() {
  return [
    createFill({
      tradeId: "buy-1",
      side: "BUY",
      price: "0.1524",
      quantity: "50",
      quoteQuantity: "7.62",
      commissionAmount: "0.05",
      commissionAsset: BASE_ASSET,
    }),
    createFill({
      tradeId: "buy-2",
      side: "BUY",
      price: "0.1519",
      quantity: "50",
      quoteQuantity: "7.595",
      commissionAmount: "0.05",
      commissionAsset: BASE_ASSET,
    }),
  ]
}

async function applyFill({ workflow, fill, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const result = await workflow.updateTradingAccounting({
    fill,
  })
  if (result.ok !== true) {
    throw result.errors?.[0] ??
      new Error("Production ADA accounting rejected a canonical scenario fill")
  }
}

async function applyFills({ workflow, fills, signal }) {
  for (const fill of fills) {
    await applyFill({
      workflow,
      fill,
      signal,
    })
  }
}

export function evaluateProductionStrategy({ workflow, price = "0.1532" }) {
  return evaluateConservativeStrategy({
    marketPrice: {
      symbol: MARKET.symbol,
      price,
      timestamp: 1_800_000_000_000,
    },
    pairConfig: PAIR_CONFIG,
    settings: {},
    portfolio: workflow.getPortfolio(),
    recoveryLedger: workflow.getRecoveryLedger({
      marketId: MARKET.id,
    }),
    marketMetadata: MARKET_METADATA,
    activeOrders: [],
  })
}

export function findRecoverySellAction({ decision }) {
  return decision.actions.find((item) =>
    item.side === "SELL" && item.purpose === "RECOVERY_SELL")
}

export function createSellFill({ action, gross, commission }) {
  return createFill({
    tradeId: "recovery-sell",
    side: "SELL",
    price: action.price,
    quantity: action.quantity,
    quoteQuantity: gross,
    commissionAmount: commission,
    commissionAsset: QUOTE_ASSET,
  })
}

export function createSellOrder({ fill, action }) {
  return new CanonicalOrder({
    clientOrderId: fill.clientOrderId,
    brokerOrderId: fill.brokerOrderId,
    market: MARKET,
    side: "SELL",
    type: "LIMIT",
    limitPrice: new Money({
      amount: action.price,
      asset: QUOTE_ASSET,
    }),
    originalQuantity: new Quantity({
      amount: action.quantity,
      asset: BASE_ASSET,
    }),
    executedQuantity: new Quantity({
      amount: action.quantity,
      asset: BASE_ASSET,
    }),
    status: "FILLED",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 2,
    completedAt: 2,
  })
}

export function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })