import { Fill } from "@coinzilla/entities"
import { compareDecimal, maxDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import { RecoveryLedger } from "../../../domain/strategies/conservative/recovery-ledger.js"
import { updateTradingAccounting as applyTradingAccounting } from "./update-trading-accounting.js"
import {
  createPortfolioLogSummary,
  createPortfolioStatsLogSummary,
  createPositionLogSummary,
  createRecoveryLedgerLogSummary,
} from "../../../application/logging/trading-state-log-summary.js"

function logExecutionReceived({ logger, fill, previousPosition, currentLedger }) {
  const commissionFacts = (fill.commissions ?? []).map(({ amount } = {}) => ({
    amount: amount?.amount,
    asset: amount?.asset?.code,
    assetId: amount?.asset?.id,
  }))
  logger.debug?.({
    message: "Execution received",
    executionId: fill.id,
    tradeId: fill.tradeId,
    brokerOrderId: fill.brokerOrderId,
    clientOrderId: fill.clientOrderId,
    marketId: fill.market.id,
    symbol: fill.market.symbol,
    side: fill.side,
    liquidityRole: fill.liquidityRole,
    executedAt: fill.executedAt,
    price: fill.price?.amount,
    quantity: fill.quantity?.amount,
    quoteQuantity: fill.quoteQuantity?.amount,
    commissionStatus: fill.commissionStatus,
    commissions: commissionFacts,
    thirdAssetCommissionQuoteValues: (fill.commissions ?? [])
      .filter(({ amount } = {}) => amount?.asset?.id !== fill.market.baseAsset.id &&
        amount?.asset?.id !== fill.market.quoteAsset.id)
      .map(({ quoteValue } = {}) => quoteValue?.amount ?? null),
    previousPosition: createPositionLogSummary({ position: previousPosition }),
    previousRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: currentLedger }),
  })
}


async function persistExecutionFill({ onOperationalStateExecutionFill, fill }) {
  if (!onOperationalStateExecutionFill) {
    return undefined
  }
  let durableResult
  try {
    durableResult = await onOperationalStateExecutionFill({ fill })
  } catch (error) {
    return toResult({ error })
  }
  if (durableResult?.ok !== true || durableResult.data?.durable !== true) {
    return toResult({
      errors: durableResult?.errors?.length
        ? durableResult.errors
        : [new Error("Execution-fill fact append did not confirm durable commitment")],
    })
  }
  return undefined
}

function hasPortfolioStatsChanged({ previousPosition, nextPosition }) {
  return [
    [previousPosition?.baseQuantity.amount, nextPosition?.baseQuantity.amount],
    [previousPosition?.freeBaseQuantity.amount, nextPosition?.freeBaseQuantity.amount],
    [previousPosition?.totalBaseQuantity.amount, nextPosition?.totalBaseQuantity.amount],
    [previousPosition?.spent.amount, nextPosition?.spent.amount],
    [previousPosition?.quoteNetCashFlow.amount, nextPosition?.quoteNetCashFlow.amount],
  ].some(([previous, next]) => compareDecimal({
    left: previous ?? "0",
    right: next ?? "0",
  }) !== 0)
}

function subtractPositionAmount({ nextPosition, previousPosition, field }) {
  return subtractDecimal({
    left: nextPosition?.[field]?.amount ?? "0",
    right: previousPosition?.[field]?.amount ?? "0",
  })
}

function createOutstandingRecoveryAmountDelta({ nextPosition, previousPosition, nextLedger, currentLedger }) {
  const nextOutstanding = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: nextPosition?.spent.amount ?? "0",
      right: nextLedger.netSellProceeds,
    }),
  })
  const previousOutstanding = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: previousPosition?.spent.amount ?? "0",
      right: currentLedger.netSellProceeds,
    }),
  })
  return subtractDecimal({
    left: nextOutstanding,
    right: previousOutstanding,
  })
}

function createRealizedNetProfitDelta({ nextPosition, previousPosition, nextLedger, currentLedger }) {
  const nextProfit = subtractDecimal({
    left: nextLedger.netSellProceeds,
    right: nextPosition?.spent.amount ?? "0",
  })
  const previousProfit = subtractDecimal({
    left: currentLedger.netSellProceeds,
    right: previousPosition?.spent.amount ?? "0",
  })
  return subtractDecimal({
    left: nextProfit,
    right: previousProfit,
  })
}

function createExecutionAccountingDelta({ nextPosition, previousPosition, nextLedger, currentLedger }) {
  return {
    portfolioActiveBase: subtractPositionAmount({
      nextPosition,
      previousPosition,
      field: "baseQuantity",
    }),
    portfolioFreeBase: subtractPositionAmount({
      nextPosition,
      previousPosition,
      field: "freeBaseQuantity",
    }),
    portfolioQuoteCashFlow: subtractPositionAmount({
      nextPosition,
      previousPosition,
      field: "quoteNetCashFlow",
    }),
    positionSpent: subtractPositionAmount({
      nextPosition,
      previousPosition,
      field: "spent",
    }),
    netSellProceeds: subtractDecimal({
      left: nextLedger.netSellProceeds,
      right: currentLedger.netSellProceeds,
    }),
    outstandingRecoveryAmount: createOutstandingRecoveryAmountDelta({
      nextPosition,
      previousPosition,
      nextLedger,
      currentLedger,
    }),
    realizedNetProfit: createRealizedNetProfitDelta({
      nextPosition,
      previousPosition,
      nextLedger,
      currentLedger,
    }),
  }
}

function logExecutionAccounted({ logger, fill, result, previousPosition, currentLedger, nextPosition, nextLedger }) {
  if (result.data.applied === true && hasPortfolioStatsChanged({ previousPosition, 
    nextPosition })) {
    const portfolioStats = createPortfolioStatsLogSummary({ position: nextPosition })
    if (portfolioStats) {
      logger.info?.(portfolioStats)
    }
  }
  logger.debug?.({
    message: "Execution accounted",
    executionId: fill.id,
    tradeId: fill.tradeId,
    symbol: fill.market.symbol,
    applied: result.data.applied,
    duplicate: result.data.duplicate,
    nextPosition: createPositionLogSummary({ position: nextPosition }),
    nextRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: nextLedger }),
    accountingDelta: createExecutionAccountingDelta({
      nextPosition,
      previousPosition,
      nextLedger,
      currentLedger,
    }),
  })
}

function logExecutionRejected({ logger, fill, result, previousPortfolio, currentLedger }) {
  logger.error?.({
    message: "accounting execution rejected",
    executionId: fill.id,
    tradeId: fill.tradeId,
    symbol: fill.market.symbol,
    errors: (result.errors ?? []).map((error) => ({
      name: error?.name,
      message: error?.message ?? String(error),
      stack: error?.stack,
    })),
    unchangedPortfolio: createPortfolioLogSummary({
      portfolio: previousPortfolio,
      marketId: fill.market.id,
    }),
    unchangedRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: currentLedger }),
  })
}

function prepareTradingAccounting({
  state,
  fill,
  logger,
  collectThirdAssetCommissions,
}) {
  if (!(fill instanceof Fill)) {
    logger.error?.({
      message: "accounting rejected non-canonical fill",
      fillType: fill?.constructor?.name ?? typeof fill,
    })
    return { result: toResult({ error: new TypeError("updateTradingAccounting requires a canonical Fill") }) }
  }

  const thirdAssetCommissions = collectThirdAssetCommissions({ fill })
  if (thirdAssetCommissions?.ok === false) {
    return { result: thirdAssetCommissions }
  }
  const previousPortfolio = state.portfolio
  const currentLedger = state.recoveryLedgers.get(fill.market.id) ??
    RecoveryLedger.empty({ market: fill.market })
  const previousPosition = previousPortfolio.getPosition({
    marketId: fill.market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  logExecutionReceived({
    logger,
    fill,
    previousPosition,
    currentLedger,
  })
  return {
    previousPortfolio,
    currentLedger,
    previousPosition,
    thirdAssetCommissions,
  }
}

async function persistTradingAccountingEffects({
  fill,
  result,
  thirdAssetCommissions,
  onCommissionAsset,
  onOperationalStateExecutionFill,
  captureThirdAssetCommissionBaselines,
  logger,
}) {
  if (!result.ok || result.data.applied !== true) {
    return undefined
  }
  if (thirdAssetCommissions.size > 0) {
    await captureThirdAssetCommissionBaselines({
      onCommissionAsset,
      logger,
      fill,
      commissions: thirdAssetCommissions,
    })
  }
  if (!onOperationalStateExecutionFill) {
    return undefined
  }
  return persistExecutionFill({ onOperationalStateExecutionFill,
    fill })
}

function publishTradingAccountingResult({ state, fill, logger, result, prepared } = {}) {
  if (result.ok) {
    state.portfolio = result.data.portfolio
    state.recoveryLedgers.set(fill.market.id, result.data.recoveryLedger)
    const nextPosition = state.portfolio.getPosition({
      marketId: fill.market.id,
      strategyId: StrategyId.COIN_GRABBER,
    })
    logExecutionAccounted({
      logger,
      fill,
      result,
      previousPosition: prepared.previousPosition,
      currentLedger: prepared.currentLedger,
      nextPosition,
      nextLedger: result.data.recoveryLedger,
    })
    return
  }
  logExecutionRejected({
    logger,
    fill,
    result,
    previousPortfolio: prepared.previousPortfolio,
    currentLedger: prepared.currentLedger,
  })
}

async function runTradingAccountingTransition({
  state,
  fill,
  logger,
  onCommissionAsset,
  onOperationalStateExecutionFill,
  collectThirdAssetCommissions,
  captureThirdAssetCommissionBaselines,
}) {
  const prepared = prepareTradingAccounting({
    state,
    fill,
    logger,
    collectThirdAssetCommissions,
  })
  if (prepared.result) {
    return prepared.result
  }
  const result = applyTradingAccounting({
    portfolio: state.portfolio,
    recoveryLedger: prepared.currentLedger,
    fill,
  })
  const durableFailure = await persistTradingAccountingEffects({
    fill,
    result,
    thirdAssetCommissions: prepared.thirdAssetCommissions,
    onCommissionAsset,
    onOperationalStateExecutionFill,
    captureThirdAssetCommissionBaselines,
    logger,
  })
  if (durableFailure) {
    return durableFailure
  }
  publishTradingAccountingResult({ state,
    fill,
    logger,
    result,
    prepared })
  return result
}

async function runUpdateTradingAccounting(input = {}) {
  return input.enqueueTransition(() => runTradingAccountingTransition(input))
}


export function createTradingAccountingWorkflow({
  state,
  enqueueTransition,
  collectThirdAssetCommissions,
  captureThirdAssetCommissionBaselines,
  logger,
  onCommissionAsset,
  onOperationalStateExecutionFill,
} = {}) {
  if (!state || typeof state !== "object") {
    throw new TypeError("Conservative trading accounting requires account state")
  }
  if (typeof enqueueTransition !== "function") {
    throw new TypeError("Conservative trading accounting requires the account transition queue")
  }
  if (typeof collectThirdAssetCommissions !== "function") {
    throw new TypeError("Conservative trading accounting requires the shared commission collector")
  }
  if (typeof captureThirdAssetCommissionBaselines !== "function") {
    throw new TypeError("Conservative trading accounting requires the shared commission-baseline effect")
  }
  const updateTradingAccounting = ({ fill } = {}) => runUpdateTradingAccounting({
    state,
    enqueueTransition,
    fill,
    logger,
    onCommissionAsset,
    onOperationalStateExecutionFill,
    collectThirdAssetCommissions,
    captureThirdAssetCommissionBaselines,
  })
  return {
    updateTradingAccounting,
    updatePortfolio: updateTradingAccounting,
  }
}
