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

function logLegacyPositionReducerEvaluationStarted({ logger, symbol } = {}) {
  logger?.debug?.({
    message: "Harvester Legacy Position Reducer evaluation started",
    symbol,
  })
}

function logLegacyPositionReducerEvaluationCompleted({ logger, symbol, result } = {}) {
  const decision = result.data?.decision
  logger?.debug?.({
    message: "Harvester Legacy Position Reducer evaluation completed",
    symbol,
    outcome: decision?.outcome ?? (result.data?.skipped === true ? "SKIPPED" : "COMPLETED"),
    reasonCode: decision?.reasonCode,
    explanation: decision?.explanation,
  })
}

function logLegacyPositionReducerEvaluationFailed({ logger, symbol, error } = {}) {
  logger?.error?.({
    message: "Harvester Legacy Position Reducer evaluation failed",
    symbol,
    error,
  })
}

function combineStrategyTransitionResults({ conservativeResult, legacyPositionReducerResult } = {}) {
  if (legacyPositionReducerResult.data?.skipped === true) {
    return conservativeResult
  }
  if (conservativeResult?.ok !== true || conservativeResult.data?.skipped === true) {
    return legacyPositionReducerResult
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
} = {}) {
  if (legacyPositionReducerResult?.ok !== true) {
    logLegacyPositionReducerEvaluationFailed({
      logger,
      symbol,
      error: legacyPositionReducerResult?.errors?.[0],
    })
    return legacyPositionReducerResult
  }
  logLegacyPositionReducerEvaluationCompleted({
    logger,
    symbol,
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
  logLegacyPositionReducerEvaluationStarted({
    logger,
    symbol,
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
    })
  } catch (error) {
    logLegacyPositionReducerEvaluationFailed({
      logger,
      symbol,
      error,
    })
    return toResult({ error })
  }
}
// Compatibility boundary for historical runtime composition callers.
export function evaluateRecoverySellerTransitionForMarket({
  dependencies = {},
  options,
  conservativeResult,
} = {}) {
  return evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      ...dependencies,
      evaluateLegacyPositionReducerTransition:
        dependencies.evaluateLegacyPositionReducerTransition ??
        dependencies.evaluateRecoverySellerTransition,
      authorizeLegacyPositionReducerAction:
        dependencies.authorizeLegacyPositionReducerAction ??
        dependencies.authorizeRecoverySellerAction,
      legacyPositionReducerPairs:
        dependencies.legacyPositionReducerPairs ?? dependencies.recoverySellerPairs,
      legacyPositionReducerWorkflow:
        dependencies.legacyPositionReducerWorkflow ?? dependencies.recoverySellerWorkflow,
      legacyPositionReducerStopWorkflow:
        dependencies.legacyPositionReducerStopWorkflow ?? dependencies.recoverySellerStopWorkflow,
      submitLegacyPositionReducerOrder:
        dependencies.submitLegacyPositionReducerOrder ?? dependencies.submitRecoverySellerOrder,
      getLegacyPositionReducerMarketMetadata:
        dependencies.getLegacyPositionReducerMarketMetadata ??
        dependencies.getRecoverySellerMarketMetadata,
      legacyPositionReducerLogger:
        dependencies.legacyPositionReducerLogger ?? dependencies.recoverySellerLogger,
    },
    options,
    conservativeResult,
  })
}
