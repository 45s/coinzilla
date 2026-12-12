import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { RecoveryLedger } from "../../../../src/strategies/coin-grabber/conservative/domain/recovery-ledger.js"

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

function createCommission({ amount, asset }) {
  return new Commission({
    amount: new Money({
      amount,
      asset,
    }),
  })
}

function createFill({
  tradeId,
  side,
  price,
  quantity,
  quoteQuantity,
  commissions,
  executedAt,
}) {
  return new Fill({
    tradeId,
    brokerOrderId: `accounting-order-${tradeId}`,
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
    commissions,
    commissionStatus: "COMPLETE",
    executedAt,
  })
}

function createAccountingFills() {
  return [
    createFill({
      tradeId: "buy-at-two",
      side: "BUY",
      price: "2",
      quantity: "10",
      quoteQuantity: "20",
      commissions: [
        createCommission({
          amount: "0.2",
          asset: QUOTE_ASSET,
        }),
      ],
      executedAt: 1_800_000_000_001,
    }),
    createFill({
      tradeId: "buy-at-three",
      side: "BUY",
      price: "3",
      quantity: "5",
      quoteQuantity: "15",
      commissions: [
        createCommission({
          amount: "0.1",
          asset: BASE_ASSET,
        }),
      ],
      executedAt: 1_800_000_000_002,
    }),
    createFill({
      tradeId: "partial-sell-at-four",
      side: "SELL",
      price: "4",
      quantity: "4",
      quoteQuantity: "16",
      commissions: [
        createCommission({
          amount: "0.16",
          asset: QUOTE_ASSET,
        }),
      ],
      executedAt: 1_800_000_000_003,
    }),
  ]
}

function applyCanonicalFill({ portfolio, ledger, fill }) {
  const portfolioResult = portfolio.applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const ledgerResult = ledger.applyFill({
    fill,
  })
  return {
    portfolio: portfolioResult.portfolio,
    ledger: ledgerResult.ledger,
    portfolioApplied: portfolioResult.applied,
    ledgerApplied: ledgerResult.applied,
  }
}

function getAccountingSnapshot({ portfolio, ledger }) {
  const position = portfolio.getPosition({
    symbol: MARKET.symbol,
    strategyId: StrategyId.COIN_GRABBER,
  })
  return {
    quantity: position.quantity.amount,
    spent: position.spent.amount,
    quoteNetCashFlow: position.quoteNetCashFlow.amount,
    buyCost: ledger.buyCost,
    netSellProceeds: ledger.netSellProceeds,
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

function createScenarioResult({ runId, output, assertions, trace }) {
  return Object.freeze({
    runId,
    source: "production-domain-function",
    passed: assertions.every((assertion) => assertion.passed),
    output: Object.freeze(output),
    assertions: Object.freeze(assertions),
    trace: Object.freeze(trace),
  })
}

function assertNotCancelled({ signal, stage }) {
  if (signal?.aborted) {
    throw new Error(`Conservative accounting scenario cancelled ${stage}`)
  }
}

function recordProductionFill({ trace, fill, result }) {
  trace.push(Object.freeze({
    source: "Portfolio.applyFill",
    fillId: fill.id,
    applied: result.portfolioApplied,
    snapshot: getAccountingSnapshot({
      portfolio: result.portfolio,
      ledger: result.ledger,
    }),
  }))
  trace.push(Object.freeze({
    source: "RecoveryLedger.applyFill",
    fillId: fill.id,
    applied: result.ledgerApplied,
    buyCost: result.ledger.buyCost,
    netSellProceeds: result.ledger.netSellProceeds,
  }))
}

function createAccountingAssertions({ output }) {
  return [
    createAssertion({
      name: "quote commission is included in the first BUY cost",
      actual: output.afterFirstBuy,
      expected: {
        quantity: "10",
        spent: "20.2",
        quoteNetCashFlow: "-20.2",
        buyCost: "20.2",
        netSellProceeds: "0",
      },
    }),
    createAssertion({
      name: "base commission reduces the second BUY net inventory",
      actual: output.afterSecondBuy,
      expected: {
        quantity: "14.9",
        spent: "35.2",
        quoteNetCashFlow: "-35.2",
        buyCost: "35.2",
        netSellProceeds: "0",
      },
    }),
    createAssertion({
      name: "partial SELL uses actual net proceeds and preserves cycle cost",
      actual: output.afterPartialSell,
      expected: {
        quantity: "10.9",
        spent: "35.2",
        quoteNetCashFlow: "-19.36",
        buyCost: "35.2",
        netSellProceeds: "15.84",
        outstandingRecoveryAmount: "19.36",
        realizedNetProfit: "-19.36",
        appliedFillCount: 3,
      },
    }),
  ]
}

export async function executeConservativeAccountingScenario({ runId, signal } = {}) {
  assertNotCancelled({
    signal,
    stage: "before fill application",
  })
  let accountingState = {
    portfolio: new Portfolio(),
    ledger: RecoveryLedger.empty({
      market: MARKET,
    }),
  }
  const trace = []
  const snapshots = []
  for (const fill of createAccountingFills()) {
    assertNotCancelled({
      signal,
      stage: "between canonical fills",
    })
    const result = applyCanonicalFill({
      portfolio: accountingState.portfolio,
      ledger: accountingState.ledger,
      fill,
    })
    accountingState = result
    recordProductionFill({
      trace,
      fill,
      result,
    })
    snapshots.push(getAccountingSnapshot(accountingState))
  }
  const output = {
    afterFirstBuy: snapshots[0],
    afterSecondBuy: snapshots[1],
    afterPartialSell: {
      ...snapshots[2],
      outstandingRecoveryAmount: accountingState.ledger.outstandingRecoveryAmount,
      realizedNetProfit: accountingState.ledger.realizedNetProfit,
      appliedFillCount: accountingState.portfolio.appliedFillIds.length,
    },
  }
  const assertions = createAccountingAssertions({
    output,
  })
  assertNotCancelled({
    signal,
    stage: "after accounting assertions",
  })
  return createScenarioResult({
    runId,
    output,
    assertions,
    trace,
  })
}
