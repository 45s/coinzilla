import { toResult } from "@coinzilla/utils"
import { MARKET_DATA_MAX_AGE_MS, MARKET_DATA_MAX_FUTURE_SKEW_MS } from "../../../domain/market/is-market-data-fresh.js"
import { createSubmissionDiagnostic } from "./transition-policy-diagnostic-data.js"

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

export function getLegacyPositionReducerEvaluationSkipExplanation({ reasonCode, symbol } = {}) {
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

function isReasonCode(value) {
  return typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)
}

function getLegacyPositionReducerEvaluationReasonCode({ result, decision } = {}) {
  return [
    result.data?.reasonCode,
    result.data?.reason,
    decision?.reasonCode,
  ].find(isReasonCode)
}

const LEGACY_POSITION_REDUCER_REASON_DESCRIPTIONS = Object.freeze({
  NO_REDUCIBLE_POSITION: "No recovery Position inventory is available for a SELL.",
  ACCOUNT_SAFETY_BLOCKER_ACTIVE: "Order submission was deferred because an account-wide safety blocker is active.",
  RECONCILIATION_INCOMPLETE: "LPR action was deferred because order reconciliation is incomplete.",
  STRATEGY_STOPPED: "LPR BUY admission is blocked because the durable STOP state is active.",
  MARKET_PAUSED: "LPR action was deferred because the market is paused.",
  BUY_EXCHANGE_FILTER_REJECTED: "The configured BUY does not satisfy the exchange trading filters.",
  INVESTMENT_LIMIT_REACHED: "The configured BUY would exceed the configured investment limit.",
  WAIT_FOR_EXISTING_RS_BUY: "An owned recovery BUY is already active; duplicate BUY creation is blocked.",
  WAIT_FOR_EXISTING_RS_SELL: "An owned recovery SELL is still active; the next BUY must wait for terminal reconciliation.",
  CYCLE_UNRESOLVED: "The recovery cycle is unresolved; a new BUY is blocked until the current cycle completes.",
  CYCLE_CLOSED: "The recovery cycle is closed; a new SELL is not eligible until a BUY fill opens a cycle.",
  BROKER_REJECTED: "The broker rejected the order submission.",
  AUTHORIZATION_DENIED: "The final submission authorization gate denied the action.",
})

function isHumanReasonText(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    /\s/.test(value) &&
    !isReasonCode(value)
}

function getExplicitLegacyPositionReducerReason({ result, decision, outcome } = {}) {
  const resultCandidates = [
    result.data?.explanation,
    result.data?.reasonText,
    isReasonCode(result.data?.reason) ? null : result.data?.reason,
  ]
  const isFinalSubmissionOutcome = [
    "DEFERRED",
    "BROKER_REJECTED",
    "AUTHORIZATION_DENIED",
  ].includes(outcome)
  const candidates = isFinalSubmissionOutcome
    ? resultCandidates
    : [
      decision?.explanation,
      decision?.reason,
      ...resultCandidates,
    ]
  return candidates.find(isHumanReasonText) ?? null
}

function ensureLegacyPositionReducerReasonPrefix(reason) {
  return reason.startsWith("REASON: ") ? reason : `REASON: ${reason}`
}

function resolveLegacyPositionReducerFallbackReason({ reasonCode } = {}) {
  if (LEGACY_POSITION_REDUCER_REASON_DESCRIPTIONS[reasonCode]) {
    return LEGACY_POSITION_REDUCER_REASON_DESCRIPTIONS[reasonCode]
  }
  if (reasonCode) {
    return `LPR decision was not executed because ${reasonCode.replaceAll("_", " ").toLowerCase()}.`
  }
  return "LPR transition completed without a human-readable policy explanation."
}

function getLegacyPositionReducerEvaluationReason({ result, decision, outcome } = {}) {
  if (["DEFERRED", "BROKER_REJECTED", "AUTHORIZATION_DENIED"].includes(outcome)) {
    const submissionDiagnostic = createSubmissionDiagnostic({
      submission: result,
      lifecycleDecision: decision,
    })
    return ensureLegacyPositionReducerReasonPrefix(submissionDiagnostic.reason)
  }
  const explicitReason = getExplicitLegacyPositionReducerReason({
    result,
    decision,
    outcome,
  })
  if (explicitReason) {
    return ensureLegacyPositionReducerReasonPrefix(explicitReason)
  }
  const reasonCode = getLegacyPositionReducerEvaluationReasonCode({
    result,
    decision,
  })
  return ensureLegacyPositionReducerReasonPrefix(
    resolveLegacyPositionReducerFallbackReason({
      reasonCode,
    }),
  )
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
    reason: getLegacyPositionReducerEvaluationReason({
      result,
      decision,
      outcome,
    }),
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

function resolveLegacyPositionReducerFreshnessReason({
  marketPrice,
  marketPriceTimestamp,
  marketPriceAgeMs,
} = {}) {
  if (!marketPrice) {
    return "PRICE_MISSING"
  }
  if (marketPriceTimestamp === null) {
    return "TIMESTAMP_MISSING_OR_INVALID"
  }
  if (marketPriceAgeMs > MARKET_DATA_MAX_AGE_MS) {
    return "PRICE_STALE"
  }
  if (marketPriceAgeMs < -MARKET_DATA_MAX_FUTURE_SKEW_MS) {
    return "TIMESTAMP_TOO_FAR_IN_FUTURE"
  }
  return "FRESHNESS_PREDICATE_REJECTED"
}

function logLegacyPositionReducerMarketPriceFreshness({
  dependencies,
  logger,
  symbol,
  marketEventId,
} = {}) {
  const marketPrice = dependencies.state?.prices?.get(symbol)
  const observedAt = (dependencies.now ?? Date.now)()
  const marketPriceTimestamp = Number.isSafeInteger(marketPrice?.timestamp)
    ? marketPrice.timestamp
    : null
  const marketPriceAgeMs = marketPriceTimestamp === null
    ? null
    : observedAt - marketPriceTimestamp
  logger?.debug?.({
    message: "LPR_ORDER_TRACE market_price.freshness",
    strategyId: "legacy-position-reducer",
    symbol,
    marketEventId,
    freshnessReason: resolveLegacyPositionReducerFreshnessReason({
      marketPrice,
      marketPriceTimestamp,
      marketPriceAgeMs,
    }),
    marketPrice: marketPrice?.price ?? null,
    marketPriceTimestamp,
    observedAt,
    marketPriceAgeMs,
    freshnessThresholdMs: MARKET_DATA_MAX_AGE_MS,
    maximumFutureSkewMs: MARKET_DATA_MAX_FUTURE_SKEW_MS,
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

async function evaluateAndHandleLegacyPositionReducerTransition({
  dependencies,
  options,
  conservativeResult,
  logger,
  symbol,
  marketEventId,
} = {}) {
  try {
    const legacyPositionReducerResult = await runLegacyPositionReducerTransition({
      dependencies,
      options,
      logger,
    })
    if (legacyPositionReducerResult?.data?.reasonCode === "MARKET_PRICE_NOT_FRESH") {
      logLegacyPositionReducerMarketPriceFreshness({
        dependencies,
        logger,
        symbol,
        marketEventId,
      })
    }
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
  return evaluateAndHandleLegacyPositionReducerTransition({
    dependencies,
    options,
    conservativeResult,
    logger,
    symbol,
    marketEventId,
  })
}
