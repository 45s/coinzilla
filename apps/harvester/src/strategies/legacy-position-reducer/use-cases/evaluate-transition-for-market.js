import { toResult } from "@coinzilla/utils"

function getLegacyPositionReducerEvaluationSkipReason({
  dependencies,
  options,
} = {}) {
  if (typeof dependencies.evaluateLegacyPositionReducerTransition !== "function") {
    return "TRANSITION_EVALUATOR_UNAVAILABLE"
  }
  if (!Object.hasOwn(dependencies.legacyPositionReducerPairs ?? {}, options.symbol)) {
    return "PAIR_NOT_CONFIGURED"
  }
  if (options.preflightOnly === true) {
    return "PREFLIGHT_ONLY"
  }
  if (options.shutdownRecoveryOnly === true) {
    return "SHUTDOWN_RECOVERY_ONLY"
  }
  return null
}

function getLegacyPositionReducerEvaluationSkipExplanation({ reasonCode, symbol } = {}) {
  switch (reasonCode) {
    case "TRANSITION_EVALUATOR_UNAVAILABLE":
      return "No LPR transition evaluator is configured for this strategy route."
    case "PAIR_NOT_CONFIGURED":
      return `No LPR pair configuration exists for ${symbol}.`
    case "PREFLIGHT_ONLY":
      return "The process is in preflight-only mode; normal LPR evaluation is intentionally skipped."
    case "SHUTDOWN_RECOVERY_ONLY":
      return "The process is restricted to shutdown recovery; normal LPR evaluation is intentionally skipped."
    default:
      return `LPR evaluation was skipped because route prerequisite ${reasonCode} was not satisfied.`
  }
}

function logLegacyPositionReducerEvaluationStarted({ logger, symbol, marketEventId } = {}) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE evaluation.started",
    strategyId: "legacy-position-reducer",
    stage: "EVALUATION_START",
    symbol,
    marketEventId,
  })
}

function getLegacyPositionReducerEvaluationOutcome({ result, decision } = {}) {
  if (result.data?.deferred === true) {
    return "DEFERRED"
  }
  if (result.data?.rejected === true) {
    return "BROKER_REJECTED"
  }
  if (result.data?.allowed === false) {
    return "AUTHORIZATION_DENIED"
  }
  if (decision?.outcome) {
    return decision.outcome
  }
  return result.data?.skipped === true ? "SKIPPED" : "COMPLETED"
}

function getLegacyPositionReducerSubmittedOrderCount({ result } = {}) {
  const submittedOrders = result.data?.submittedOrders
  return Array.isArray(submittedOrders) ? submittedOrders.length : 0
}

function getLegacyPositionReducerEvaluationReasonCode({ result, decision } = {}) {
  return result.data?.reasonCode ?? decision?.reasonCode
}

function logLegacyPositionReducerEvaluationCompleted({ logger, symbol, result, marketEventId } = {}) {
  const decision = result.data?.decision
  const outcome = getLegacyPositionReducerEvaluationOutcome({
    result,
    decision,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE evaluation.completed",
    strategyId: "legacy-position-reducer",
    stage: "EVALUATION_COMPLETE",
    symbol,
    marketEventId,
    outcome,
    reasonCode: getLegacyPositionReducerEvaluationReasonCode({
      result,
      decision,
    }),
    reason: decision?.explanation ?? decision?.reason ?? result.data?.reason ??
      "LPR transition completed without a human-readable policy explanation.",
    side: decision?.side,
    purpose: decision?.purpose,
    submitted: result.data?.submitted === true,
    deferred: result.data?.deferred === true,
    submittedOrderCount: getLegacyPositionReducerSubmittedOrderCount({ result }),
  })
}

function createLegacyPositionReducerFailureDiagnostic({ error } = {}) {
  const { cause } = error ?? {}
  return {
    name: error?.name,
    code: error?.code,
    message: error?.message,
    stack: error?.stack,
    ...(cause ? {
      cause: {
        name: cause.name,
        code: cause.code,
        message: cause.message,
        stack: cause.stack,
      },
    } : {}),
  }
}

function logLegacyPositionReducerEvaluationFailed({ logger, symbol, error, marketEventId } = {}) {
  logger?.error?.({
    message: "LPR_ORDER_TRACE evaluation.failed",
    strategyId: "legacy-position-reducer",
    stage: "EVALUATION_FAILED",
    symbol,
    marketEventId,
    reasonCode: error?.code ?? error?.name ?? "EVALUATION_FAILED",
    reason: error?.message ?? "LPR evaluation failed without an error message.",
    error: {
      name: error?.name,
      code: error?.code,
    },
    failure: createLegacyPositionReducerFailureDiagnostic({
      error,
    }),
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
    marketEventId: dependencies.state?.marketPriceEventIds?.get(options.symbol) ?? null,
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
  const { symbol } = options
  const logger = dependencies.legacyPositionReducerLogger ?? dependencies.logger
  const marketEventId = dependencies.state?.marketPriceEventIds?.get(symbol) ?? null
  const skipReason = getLegacyPositionReducerEvaluationSkipReason({
    dependencies,
    options,
  })
  if (skipReason) {
    logger?.debug?.({
      message: "LPR_ORDER_TRACE evaluation.skipped",
      strategyId: "legacy-position-reducer",
      stage: "ROUTE_DISPATCH",
      symbol,
      marketEventId,
      outcome: "SKIPPED",
      reasonCode: skipReason,
      reason: getLegacyPositionReducerEvaluationSkipExplanation({
        reasonCode: skipReason,
        symbol,
      }),
    })
    return conservativeResult
  }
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
