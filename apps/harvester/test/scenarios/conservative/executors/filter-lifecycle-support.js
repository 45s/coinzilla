import {
  Asset,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { RecoveryLedger } from "../../../../src/strategies/coin-grabber/conservative/domain/recovery-ledger.js"
import { evaluateConservativeStrategy } from "../../../../src/strategies/coin-grabber/conservative/domain/strategy.js"
import { createMarketMetadataCache } from "../../../../src/use-cases/create-market-metadata-cache.js"
import {
  classifySubmissionFailure,
  refreshFiltersAfterDefiniteBrokerRejection,
} from "../../../../src/use-cases/submission-failure-handling.js"

export const SYMBOL = "DOGEUSDT"
export const baseAsset = new Asset({
  id: "asset:DOGE",
  code: "DOGE",
})
export const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
export const market = new Market({
  venue: "binance",
  symbol: SYMBOL,
  baseAsset,
  quoteAsset,
})
export const pairConfig = Object.freeze({
  priceStepPercent: 0.05,
  investmentLimit: "100",
  orderQuantity: "100",
  keepQuantity: 1,
  minProfit: 0.01,
  fees: {
    makerRate: "0",
    takerRate: "0.00075"
  },
})

export function createMarketMetadata({
  metadataVersion,
  capturedAt
}) {
  return Object.freeze({
    market,
    orderType: "LIMIT_MAKER",
    metadataVersion,
    metadataCapturedAt: capturedAt,
    tradingRules: Object.freeze({
      constraints: Object.freeze([
        Object.freeze({
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "0.001" }),
        }),
        Object.freeze({
          type: "QUANTITY_INCREMENT",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "1" }),
        }),
        Object.freeze({
          type: "MIN_QUANTITY",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "1" }),
        }),
        Object.freeze({
          type: "MIN_NOTIONAL",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "5" }),
        }),
      ]),
    }),
  })
}

export function createRecoveryState() {
  const fill = new Fill({
    tradeId: "cg-filter-startup-buy",
    brokerOrderId: "cg-filter-startup-buy-order",
    market,
    side: "BUY",
    price: new Money({
      amount: "0.1",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "100",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const { portfolio } = new Portfolio().applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const recoveryLedger = RecoveryLedger.empty({ market }).applyFill({ fill }).ledger
  return Object.freeze({
    portfolio,
    recoveryLedger,
  })
}

export function createExistingRecoverySell() {
  return Object.freeze({
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    status: "OPEN",
    clientOrderId: "cg-filter-existing-sell",
    brokerOrderId: "broker-sell-42",
    remainingQuantity: new Quantity({
      amount: "10",
      asset: baseAsset,
    }),
  })
}

export function evaluateProductionStrategy({
  metadata,
  recoveryState,
  activeSell
}) {
  return evaluateConservativeStrategy({
    marketPrice: {
      symbol: SYMBOL,
      price: "0.1",
      timestamp: 1_800_000_000_000,
    },
    pairConfig,
    settings: {},
    portfolio: recoveryState.portfolio,
    recoveryLedger: recoveryState.recoveryLedger,
    marketMetadata: metadata,
    activeOrders: [activeSell],
  })
}

export function createScenarioContext() {
  let now = 1_800_000_000_000
  let refreshRequests = 0
  const requestedSymbols = []
  const startupMetadata = createMarketMetadata({
    metadataVersion: 0,
    capturedAt: now,
  })
  const cache = createMarketMetadataCache({
    getMarketMetadata: ({ symbol }) => {
      if (symbol !== SYMBOL) {
        throw new Error(`Unexpected startup metadata lookup for ${symbol}`)
      }
      return startupMetadata
    },
    getSymbolFilters: async ({ symbol }) => {
      refreshRequests += 1
      requestedSymbols.push(symbol)
      return {
        ok: true,
        data: createMarketMetadata({
          metadataVersion: 1,
          capturedAt: now,
        }),
      }
    },
    validateMarketMetadata: ({ marketMetadata }) => marketMetadata,
    now: () => now,
  })
  return Object.freeze({
    cache,
    startupMetadata,
    recoveryState: createRecoveryState(),
    activeSell: createExistingRecoverySell(),
    requestedSymbols,
    advanceClock: () => {
      now += 24 * 60 * 60 * 1000
    },
    getRefreshRequests: () => refreshRequests,
  })
}

