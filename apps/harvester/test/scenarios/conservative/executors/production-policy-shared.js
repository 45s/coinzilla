import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import {
  createConservativeSubmissionPolicy,
  evaluateConservativeStrategy,
  RecoveryLedger,
} from "../../../../src/strategies/coin-grabber/conservative/index.js"
import { createSubmissionGate } from "../../../../src/shared/application/create-submission-gate.js"

const BASE_ASSET = new Asset({
  id: "scenario:DOGE",
  code: "DOGE",
})
const QUOTE_ASSET = new Asset({
  id: "scenario:USDT",
  code: "USDT",
})
export const MARKET = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset: BASE_ASSET,
  quoteAsset: QUOTE_ASSET,
})
const MARKET_PRICE = Object.freeze({
  symbol: MARKET.symbol,
  price: "0.1",
  timestamp: 1_800_000_000_000,
})
export const PAIR_CONFIG = Object.freeze({
  priceStepPercent: 0.05,
  investmentLimit: "1000",
  orderQuantity: "100",
  keepQuantity: 1,
  minProfit: 0.01,
  fees: Object.freeze({
    makerRate: "0",
    takerRate: "0.00075",
  }),
})

export function createMarketMetadata({ overrides = {} } = {}) {
  const amounts = {
    PRICE_INCREMENT: "0.001",
    QUANTITY_INCREMENT: "1",
    MIN_QUANTITY: "1",
    MIN_NOTIONAL: "5",
    ...overrides,
  }
  const constraints = Object.entries(amounts).map(([type, amount]) => ({
    type,
    status: "SUPPORTED",
    value: {
      amount,
    },
  }))
  return Object.freeze({
    market: MARKET,
    orderType: "LIMIT_MAKER",
    tradingRules: Object.freeze({
      constraints: Object.freeze(constraints),
    }),
  })
}

export function createRecoveryState() {
  const fill = new Fill({
    tradeId: "conservative-policy-buy",
    brokerOrderId: "conservative-policy-buy-order",
    market: MARKET,
    side: "BUY",
    price: new Money({
      amount: "0.1",
      asset: QUOTE_ASSET,
    }),
    quantity: new Quantity({
      amount: "100",
      asset: BASE_ASSET,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: QUOTE_ASSET,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
    executedAt: 1_800_000_000_000,
  })
  const portfolioResult = new Portfolio().applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const ledgerResult = RecoveryLedger.empty({
    market: MARKET,
  }).applyFill({
    fill,
  })
  return {
    portfolio: portfolioResult.portfolio,
    recoveryLedger: ledgerResult.ledger,
  }
}

export function evaluatePolicy({
  portfolio,
  recoveryLedger,
  pairConfig = PAIR_CONFIG,
  activeOrders = [],
  marketMetadata = createMarketMetadata(),
}) {
  return evaluateConservativeStrategy({
    marketPrice: MARKET_PRICE,
    pairConfig,
    settings: {},
    portfolio,
    recoveryLedger,
    marketMetadata,
    activeOrders,
  })
}

export function selectAction({ decision, side, purpose } = {}) {
  const action = decision.actions.find((candidate) =>
    candidate.side === side && (purpose === undefined || candidate.purpose === purpose))
  if (!action) {
    return null
  }
  return {
    side: action.side,
    ...(action.purpose ? { purpose: action.purpose } : {}),
    price: action.price,
    quantity: action.quantity,
    reason: action.reason,
  }
}

export function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

export function createResult({ runId, output, assertions, trace }) {
  return Object.freeze({
    runId,
    source: "production-domain-function",
    passed: assertions.every((assertion) => assertion.passed),
    output: Object.freeze(output),
    assertions: Object.freeze(assertions),
    trace: Object.freeze(trace),
  })
}

export function recordEvaluation({ trace, name, decision }) {
  trace.push(Object.freeze({
    name,
    kind: "production-domain-function",
    source: "evaluateConservativeStrategy",
    result: decision,
  }))
}

export function assertNotCancelled({ signal, stage }) {
  if (signal?.aborted) {
    throw new Error(`Conservative production scenario cancelled ${stage}`)
  }
}

export function createSubmissionGateForOperatorPause({ portfolio }) {
  const state = {
    paused: new Set(),
    durablePausedMarkets: new Set(),
    operatorPausedMarkets: new Set([MARKET.symbol]),
    operatorAllBuysPaused: false,
    operatorBuyPausedMarkets: new Set(),
    shutdownBuyGate: false,
    prices: new Map([[MARKET.symbol, MARKET_PRICE]]),
    volatilityProtection: new Map(),
    books: new Map([[MARKET.symbol, {}]]),
  }
  const gate = createSubmissionGate({
    state,
    strategySubmissionPolicies: {
      [StrategyId.COIN_GRABBER]: createConservativeSubmissionPolicy(),
    },
    getAccountSafetyBlocker: () => null,
    isShutdownRecoverySubmissionAllowed: () => false,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    canTrade: () => true,
    isMarketPriceFresh: () => true,
    getPortfolio: () => portfolio,
    getRecoveryLedger: () => null,
    isVolatilityProtectionEnabledForSymbol: () => false,
    isMarketBookFresh: () => true,
    isPostOnlyOrderCrossing: () => false,
  })
  return gate({
    order: {
      market: MARKET,
      side: "BUY",
      type: "LIMIT_MAKER",
    },
    purpose: "STANDING_BUY",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
    },
  })
}

