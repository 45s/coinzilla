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
import { RecoveryLedger } from "../../../../src/strategies/coin-grabber/conservative/domain/recovery-ledger.js"
import { evaluateConservativeStrategy } from "../../../../src/strategies/coin-grabber/conservative/domain/strategy.js"
import { evaluateTrailingBuyRepricing } from "../../../../src/strategies/coin-grabber/conservative/domain/trailing-buy-repricing.js"
import { createSubmissionGate } from "../../../../src/shared/application/create-submission-gate.js"

const BASE_ASSET = new Asset({
  id: "scenario:DOGE",
  code: "DOGE",
})
const QUOTE_ASSET = new Asset({
  id: "scenario:USDT",
  code: "USDT",
})
const MARKET = new Market({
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
const PAIR_CONFIG = Object.freeze({
  priceStepPercent: 0.05,
  orderQuantity: 100,
  keepQuantity: 1,
  minProfit: 0.01,
  makerPercent: 0,
  takerPercent: 0.075,
})

function createMarketMetadata({ overrides = {} } = {}) {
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

function createRecoveryState() {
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

function evaluatePolicy({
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

function selectAction({ decision, side, purpose } = {}) {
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

function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function createResult({ runId, output, assertions, trace }) {
  return Object.freeze({
    runId,
    source: "production-domain-function",
    passed: assertions.every((assertion) => assertion.passed),
    output: Object.freeze(output),
    assertions: Object.freeze(assertions),
    trace: Object.freeze(trace),
  })
}

function recordEvaluation({ trace, name, decision }) {
  trace.push(Object.freeze({
    name,
    kind: "production-domain-function",
    source: "evaluateConservativeStrategy",
    result: decision,
  }))
}

function assertNotCancelled({ signal, stage }) {
  if (signal?.aborted) {
    throw new Error(`Conservative production scenario cancelled ${stage}`)
  }
}

function createSubmissionGateForOperatorPause({ portfolio }) {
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

function evaluateEntryDecisions({ trace, emptyPortfolio }) {
  const initialDecision = evaluatePolicy({
    portfolio: emptyPortfolio,
  })
  recordEvaluation({
    trace,
    name: "initial-entry",
    decision: initialDecision,
  })
  const activeBuyDecision = evaluatePolicy({
    portfolio: emptyPortfolio,
    activeOrders: [{
      market: MARKET,
      side: "BUY",
      status: "OPEN",
    }],
  })
  recordEvaluation({
    trace,
    name: "duplicate-entry-block",
    decision: activeBuyDecision,
  })
  const investmentCapDecision = evaluatePolicy({
    portfolio: emptyPortfolio,
    pairConfig: {
      ...PAIR_CONFIG,
      investment: 5,
    },
  })
  recordEvaluation({
    trace,
    name: "investment-cap",
    decision: investmentCapDecision,
  })
  return {
    initialBuy: selectAction({
      decision: initialDecision,
      side: "BUY",
    }),
    activeBuyDecision,
    investmentCapDecision,
  }
}

function evaluateRecoveryDecision({ trace }) {
  const recoveryState = createRecoveryState()
  const decision = evaluatePolicy(recoveryState)
  recordEvaluation({
    trace,
    name: "active-recovery",
    decision,
  })
  return {
    sell: selectAction({
      decision,
      side: "SELL",
      purpose: "RECOVERY_SELL",
    }),
    positionQuantity: recoveryState.portfolio.getPosition({
      symbol: MARKET.symbol,
      strategyId: StrategyId.COIN_GRABBER,
    }).quantity.amount,
  }
}

function evaluateTrailingBuy({ trace }) {
  const result = {
    belowThreshold: evaluateTrailingBuyRepricing({
      marketPrice: "100.0499",
      referencePrice: "100",
      priceStepPercent: "0.05",
    }),
    atThreshold: evaluateTrailingBuyRepricing({
      marketPrice: "100.05",
      referencePrice: "100",
      priceStepPercent: "0.05",
    }),
  }
  trace.push(Object.freeze({
    name: "trailing-buy-threshold",
    kind: "production-domain-function",
    source: "evaluateTrailingBuyRepricing",
    result,
  }))
  return result
}

function createDecisionEntryAssertions({ output }) {
  return [
    createAssertion({
      name: "initial BUY is permitted and rounded to the price tick",
      actual: output.initialBuy,
      expected: {
        side: "BUY",
        price: "0.099",
        quantity: "100",
        reason: "INITIAL_BUY",
      },
    }),
    createAssertion({
      name: "an active BUY suppresses a duplicate BUY",
      actual: output.activeBuyDecision,
      expected: {
        action: "NO_ACTION",
        actions: [],
      },
    }),
    createAssertion({
      name: "investment cap suppresses an unaffordable BUY",
      actual: output.investmentCapDecision,
      expected: {
        action: "NO_ACTION",
        actions: [],
      },
    }),
  ]
}

function createDecisionLifecycleAssertions({ output }) {
  return [
    createAssertion({
      name: "active recovery emits only the profitable recovery SELL",
      actual: output.recoverySell,
      expected: {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        price: "0.102",
        quantity: "99",
        reason: "RECOVER_INVESTED_CAPITAL_AND_MIN_PROFIT",
      },
    }),
    createAssertion({
      name: "trailing BUY waits for a full configured step",
      actual: output.trailingBuy,
      expected: {
        belowThreshold: {
          shouldReplace: false,
          adjustmentThreshold: "100.05",
        },
        atThreshold: {
          shouldReplace: true,
          adjustmentThreshold: "100.05",
        },
      },
    }),
  ]
}

function createDecisionSafetyAssertions({ output }) {
  return [
    createAssertion({
      name: "operator pause blocks the final BUY submission gate",
      actual: output.safetyGate,
      expected: {
        allowed: false,
        reason: "OPERATOR_MARKET_PAUSED",
      },
    }),
    createAssertion({
      name: "policy evaluation does not mutate Portfolio accounting",
      actual: output.emptyPortfolioPositionCount,
      expected: 0,
    }),
    createAssertion({
      name: "recovery policy evaluation preserves the authoritative Position",
      actual: output.recoveryPositionQuantity,
      expected: "100",
    }),
  ]
}

function createDecisionOutput({ entry, recovery, trailingBuy, safetyGate, emptyPortfolio }) {
  return {
    initialBuy: entry.initialBuy,
    activeBuyDecision: {
      action: entry.activeBuyDecision.action,
      actions: [...entry.activeBuyDecision.actions],
    },
    investmentCapDecision: {
      action: entry.investmentCapDecision.action,
      actions: [...entry.investmentCapDecision.actions],
    },
    recoverySell: recovery.sell,
    trailingBuy,
    safetyGate: {
      allowed: safetyGate.allowed,
      reason: safetyGate.reason,
    },
    emptyPortfolioPositionCount: emptyPortfolio.positions.length,
    recoveryPositionQuantity: recovery.positionQuantity,
  }
}

export async function executeConservativeDecisionScenario({ runId, signal } = {}) {
  assertNotCancelled({
    signal,
    stage: "before policy evaluation",
  })
  const trace = []
  const emptyPortfolio = new Portfolio()
  const entry = evaluateEntryDecisions({
    trace,
    emptyPortfolio,
  })
  const recovery = evaluateRecoveryDecision({
    trace,
  })
  const trailingBuy = evaluateTrailingBuy({
    trace,
  })
  const safetyGate = createSubmissionGateForOperatorPause({
    portfolio: emptyPortfolio,
  })
  trace.push(Object.freeze({
    name: "operator-safety-gate",
    kind: "production-application-function",
    source: "createSubmissionGate",
    result: safetyGate,
  }))
  const output = createDecisionOutput({
    entry,
    recovery,
    trailingBuy,
    safetyGate,
    emptyPortfolio,
  })
  const assertions = [
    ...createDecisionEntryAssertions({
      output,
    }),
    ...createDecisionLifecycleAssertions({
      output,
    }),
    ...createDecisionSafetyAssertions({
      output,
    }),
  ]
  assertNotCancelled({
    signal,
    stage: "after policy evaluation",
  })
  return createResult({
    runId,
    output,
    assertions,
    trace,
  })
}

function evaluateFilterCase({ trace, name, overrides }) {
  const recoveryState = createRecoveryState()
  const decision = evaluatePolicy({
    ...recoveryState,
    marketMetadata: createMarketMetadata({
      overrides,
    }),
  })
  recordEvaluation({
    trace,
    name,
    decision,
  })
  return decision
}

function selectSell({ decision }) {
  const action = selectAction({
    decision,
    side: "SELL",
    purpose: "RECOVERY_SELL",
  })
  return action
    ? {
      quantity: action.quantity,
      price: action.price,
    }
    : null
}

function selectDisposition({ decision }) {
  return decision.inventoryDisposition
    ? {
      status: decision.inventoryDisposition.status,
      reason: decision.inventoryDisposition.reason,
    }
    : null
}

function evaluateBasicFilterCases({ trace }) {
  return {
    validSell: evaluateFilterCase({
      trace,
      name: "valid-precision",
      overrides: {},
    }),
    minimumPrice: evaluateFilterCase({
      trace,
      name: "minimum-price",
      overrides: {
        MIN_PRICE: "0.103",
      },
    }),
    maximumPrice: evaluateFilterCase({
      trace,
      name: "maximum-price",
      overrides: {
        MAX_PRICE: "0.101",
      },
    }),
  }
}

function evaluateQuantityFilterCases({ trace }) {
  return {
    maximumQuantity: evaluateFilterCase({
      trace,
      name: "maximum-quantity",
      overrides: {
        MAX_QUANTITY: "50",
      },
    }),
    maximumNotional: evaluateFilterCase({
      trace,
      name: "maximum-notional",
      overrides: {
        MAX_NOTIONAL: "5.1",
      },
    }),
    minimumQuantity: evaluateFilterCase({
      trace,
      name: "minimum-quantity",
      overrides: {
        MIN_QUANTITY: "100",
      },
    }),
    minimumNotional: evaluateFilterCase({
      trace,
      name: "minimum-notional",
      overrides: {
        MIN_NOTIONAL: "10.1",
      },
    }),
  }
}

function createFilterOutput({ basic, quantity }) {
  return {
    validSell: selectSell({
      decision: basic.validSell,
    }),
    minimumPriceSell: selectSell({
      decision: basic.minimumPrice,
    }),
    maximumPriceDisposition: selectDisposition({
      decision: basic.maximumPrice,
    }),
    maximumQuantitySell: selectSell({
      decision: quantity.maximumQuantity,
    }),
    maximumNotionalSell: selectSell({
      decision: quantity.maximumNotional,
    }),
    minimumQuantityDisposition: selectDisposition({
      decision: quantity.minimumQuantity,
    }),
    minimumNotionalDisposition: selectDisposition({
      decision: quantity.minimumNotional,
    }),
  }
}

function createFilterPrecisionAssertions({ output }) {
  return [
    createAssertion({
      name: "valid recovery SELL uses exact tick and step precision",
      actual: output.validSell,
      expected: {
        quantity: "99",
        price: "0.102",
      },
    }),
    createAssertion({
      name: "minimum price is rounded upward to the valid tick",
      actual: output.minimumPriceSell,
      expected: {
        quantity: "99",
        price: "0.103",
      },
    }),
    createAssertion({
      name: "maximum price blocks an unplaceable recovery SELL",
      actual: output.maximumPriceDisposition,
      expected: {
        status: "PRICE_FILTER_BLOCKED",
        reason: "MAX_PRICE",
      },
    }),
  ]
}

function createFilterQuantityAssertions({ output }) {
  return [
    createAssertion({
      name: "maximum quantity caps the current SELL",
      actual: output.maximumQuantitySell,
      expected: {
        quantity: "50",
        price: "0.102",
      },
    }),
    createAssertion({
      name: "maximum notional caps the current SELL at a valid quantity step",
      actual: output.maximumNotionalSell,
      expected: {
        quantity: "50",
        price: "0.102",
      },
    }),
    createAssertion({
      name: "minimum quantity rejects a non-executable residual",
      actual: output.minimumQuantityDisposition,
      expected: {
        status: "EXCHANGE_CONSTRAINED_DUST",
        reason: "MIN_QUANTITY",
      },
    }),
    createAssertion({
      name: "minimum notional rejects a non-executable residual",
      actual: output.minimumNotionalDisposition,
      expected: {
        status: "EXCHANGE_CONSTRAINED_DUST",
        reason: "MIN_NOTIONAL",
      },
    }),
  ]
}

export async function executeConservativeFilterScenario({ runId, signal } = {}) {
  assertNotCancelled({
    signal,
    stage: "before filter evaluation",
  })
  const trace = []
  const basic = evaluateBasicFilterCases({
    trace,
  })
  const quantity = evaluateQuantityFilterCases({
    trace,
  })
  const output = createFilterOutput({
    basic,
    quantity,
  })
  const assertions = [
    ...createFilterPrecisionAssertions({
      output,
    }),
    ...createFilterQuantityAssertions({
      output,
    }),
  ]
  assertNotCancelled({
    signal,
    stage: "after filter evaluation",
  })
  return createResult({
    runId,
    output,
    assertions,
    trace,
  })
}
