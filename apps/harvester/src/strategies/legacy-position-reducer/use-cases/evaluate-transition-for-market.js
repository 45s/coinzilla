import { toResult } from "@coinzilla/utils"

function shouldEvaluateLegacyPositionReducerTransition({
  dependencies,
  options,
} = {}) {
  return typeof dependencies.evaluateLegacyPositionReducerTransition === "function" &&
    Object.hasOwn(dependencies.legacyPositionReducerPairs ?? {}, options.symbol) &&
    options.preflightOnly !== true &&
    options.shutdownRecoveryOnly !== true
}

function logLegacyPositionReducerEvaluationStarted({ logger, symbol, marketEventId } = {}) {
  logger?.debug?.({
    message: "Harvester Legacy Position Reducer evaluation started",
    strategyId: "legacy-position-reducer",
    symbol,
    marketEventId,
  })
}

function logLegacyPositionReducerEvaluationCompleted({ logger, symbol, result, marketEventId } = {}) {
  const decision = result.data?.decision
  logger?.debug?.({
    message: "Harvester Legacy Position Reducer evaluation completed",
    strategyId: "legacy-position-reducer",
    symbol,
    marketEventId,
    outcome: decision?.outcome ?? (result.data?.skipped === true ? "SKIPPED" : "COMPLETED"),
    reasonCode: decision?.reasonCode ?? result.data?.reasonCode ?? result.data?.reason,
    explanation: decision?.explanation,
  })
}

function logLegacyPositionReducerEvaluationFailed({ logger, symbol, error, marketEventId } = {}) {
  logger?.error?.({
    message: "Harvester Legacy Position Reducer evaluation failed",
    strategyId: "legacy-position-reducer",
    symbol,
    marketEventId,
    error,
  })
}

function combineStrategyTransitionResults({ conservativeResult, legacyPositionReducerResult } = {}) {
  if (conservativeResult?.ok !== true) {
    return conservativeResult
  }
  return toResult({
    data: {
      ...conservativeResult.data,
      legacyPositionReducer: legacyPositionReducerResult.data,
    },
  })
}

async function runLegacyPositionReducerTransition({
  dependencies,
  options,
  logger,
} = {}) {
  return dependencies.evaluateLegacyPositionReducerTransition({
    ...options,
    state: dependencies.state,
    hasBlockingOpenOrdersForSymbol: dependencies.hasBlockingOpenOrdersForSymbol,
    authorizeLegacyPositionReducerAction: dependencies.authorizeLegacyPositionReducerAction,
    legacyPositionReducerPairs: dependencies.legacyPositionReducerPairs,
    legacyPositionReducerWorkflow: dependencies.legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow,
    submitLegacyPositionReducerOrder: dependencies.submitLegacyPositionReducerOrder,
    getLegacyPositionReducerMarketMetadata: dependencies.getLegacyPositionReducerMarketMetadata,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    getCurrentMarketMetadata: dependencies.getCurrentMarketMetadata,
    getAccountSnapshot: dependencies.getAccountSnapshot,
    getAdditionalTrackedBaseQuantity: dependencies.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: dependencies.getAdditionalTrackedQuoteCashFlow,
    pause: dependencies.pause,
    eventPublisher: dependencies.eventPublisher,
    submit: dependencies.submit,
    canTrade: dependencies.canTrade,
    isStopping: dependencies.isStopping,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    logger,
  })
}

function handleLegacyPositionReducerTransitionResult({
  conservativeResult,
  legacyPositionReducerResult,
  logger,
  symbol,
  marketEventId,
} = {}) {
  if (legacyPositionReducerResult?.ok !== true) {
    logLegacyPositionReducerEvaluationFailed({
      logger,
      symbol,
      marketEventId,
      error: legacyPositionReducerResult?.errors?.[0],
    })
    return legacyPositionReducerResult
  }
  logLegacyPositionReducerEvaluationCompleted({
    logger,
    symbol,
    marketEventId,
    result: legacyPositionReducerResult,
  })
  return combineStrategyTransitionResults({
    conservativeResult,
    legacyPositionReducerResult,
  })
}

export async function evaluateLegacyPositionReducerTransitionForMarket({
  dependencies,
  options,
  conservativeResult,
} = {}) {
  if (!shouldEvaluateLegacyPositionReducerTransition({
    dependencies,
    options,
  })) {
    return conservativeResult
  }
  const { symbol } = options
  const logger = dependencies.legacyPositionReducerLogger ?? dependencies.logger
  const marketEventId = dependencies.state?.marketPriceEventIds?.get(symbol) ?? null
  logLegacyPositionReducerEvaluationStarted({
    logger,
    symbol,
    marketEventId,
  })
  try {
    const legacyPositionReducerResult = await runLegacyPositionReducerTransition({
      dependencies,
      options,
      logger,
    })
    return handleLegacyPositionReducerTransitionResult({
      conservativeResult,
      legacyPositionReducerResult,
      logger,
      symbol,
      marketEventId,
    })
  } catch (error) {
    logLegacyPositionReducerEvaluationFailed({
      logger,
      symbol,
      marketEventId,
      error,
    })
    return toResult({ error })
  }
}
