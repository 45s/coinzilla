import { toResult } from "@coinzilla/utils"
import { evaluateLegacyPositionReducerSellDecision } from "../domain/evaluate-sell-decision.js"
import { createLegacyPositionReducerTransitionEvaluator } from "./create-transition-evaluator.js"
import {
  ensureLprReasonPrefix,
  traceLprOrder,
} from "./runtime-readiness.js"
import {
  createLegacyPositionReducerRuntimeSnapshotDiagnostic,
  getLegacyPositionReducerRuntimeSnapshot,
  traceRuntimeSnapshot,
} from "./runtime-diagnostics.js"

function assertRuntimeDependencies({
  legacyPositionReducerWorkflow,
  legacyPositionReducerStopWorkflow,
  getLegacyPositionReducerMarketMetadata,
  getAccountSnapshot,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  submitOrder,
}) {
  const dependencies = [
    [legacyPositionReducerWorkflow?.getTransitionSnapshot, "legacyPositionReducerWorkflow.getTransitionSnapshot"],
    [legacyPositionReducerStopWorkflow?.getState, "legacyPositionReducerStopWorkflow.getState"],
    [legacyPositionReducerStopWorkflow?.isBuyAdmissionBlocked, "legacyPositionReducerStopWorkflow.isBuyAdmissionBlocked"],
    [legacyPositionReducerStopWorkflow?.isSellAdmissionBlocked, "legacyPositionReducerStopWorkflow.isSellAdmissionBlocked"],
    [getLegacyPositionReducerMarketMetadata, "getLegacyPositionReducerMarketMetadata"],
    [getAccountSnapshot, "getAccountSnapshot"],
    [isMarketPriceFresh, "isMarketPriceFresh"],
    [isStopping, "isStopping"],
    [hasBlockingOpenOrdersForSymbol, "hasBlockingOpenOrdersForSymbol"],
    [submitOrder, "submitOrder"],
  ]
  for (const [dependency, name] of dependencies) {
    if (typeof dependency !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
}

function createRuntimeTransitionEvaluator({
  legacyPositionReducerWorkflow,
  legacyPositionReducerStopWorkflow,
  getLegacyPositionReducerMarketMetadata,
  getAccountSnapshot,
  getPortfolio,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  submitOrder,
  authorizeAction,
  evaluateBuyDecision,
  evaluateSellDecision,
  logger,
}) {
  const traceLogger = logger
  assertRuntimeDependencies({
    legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow,
    getLegacyPositionReducerMarketMetadata,
    getAccountSnapshot,
    getPortfolio,
    isMarketPriceFresh,
    isStopping,
    hasBlockingOpenOrdersForSymbol,
    submitOrder,
  })
  return createLegacyPositionReducerTransitionEvaluator({
    logger: traceLogger,
    getSnapshot: async (input) => {
      const snapshot = await getLegacyPositionReducerRuntimeSnapshot({
        input,
        legacyPositionReducerWorkflow,
        legacyPositionReducerStopWorkflow,
        getAccountSnapshot,
        getPortfolio,
        isMarketPriceFresh,
        isStopping,
        hasBlockingOpenOrdersForSymbol,
      })
      const diagnostic = createLegacyPositionReducerRuntimeSnapshotDiagnostic({
        input,
        snapshot,
      })
      traceRuntimeSnapshot({
        logger: traceLogger,
        diagnostic,
      })
      return snapshot
    },
    submitOrder,
    authorizeAction,
    evaluateBuyDecision,
    evaluateSellDecision,
  })
}

function createRuntimeSkipResult({ logger, symbol, reasonCode, reason, marketPrice }) {
  const explanation = ensureLprReasonPrefix(reason)
  traceLprOrder({
    logger,
    event: {
      message: "LPR_ORDER_TRACE runtime.skipped",
      symbol,
      reasonCode,
      reason: explanation,
      marketPrice: marketPrice?.price ?? null,
    },
  })
  return toResult({
    data: {
      skipped: true,
      reasonCode,
      reason: explanation,
    },
  })
}

async function getRuntimeMarketMetadataResult({
  symbol,
  getLegacyPositionReducerMarketMetadata,
  logger,
}) {
  let marketMetadata
  try {
    marketMetadata = await getLegacyPositionReducerMarketMetadata({ symbol })
  } catch (error) {
    traceLprOrder({
      logger,
      event: {
        message: "LPR_ORDER_TRACE runtime.market_metadata.error",
        symbol,
        reasonCode: error?.code ?? error?.name ?? "MARKET_METADATA_READ_FAILED",
        reason: error?.message ?? "Market metadata could not be loaded.",
        error: {
          name: error?.name,
          code: error?.code,
        },
      },
    })
    return toResult({ error })
  }
  if (!marketMetadata) {
    traceLprOrder({
      logger,
      event: {
        message: "LPR_ORDER_TRACE runtime.failed",
        symbol,
        reasonCode: "MARKET_METADATA_UNAVAILABLE",
        reason: `Market metadata is unavailable for ${symbol}; LPR cannot validate exchange trading rules.`,
      },
    })
    return toResult({
      error: new TypeError(`Legacy Position Reducer market metadata is unavailable for ${symbol}`),
    })
  }
  return toResult({ data: marketMetadata })
}

async function resolveLegacyPositionReducerRuntimeContext({
  input,
  legacyPositionReducerPairs,
  isMarketPriceFresh,
  getLegacyPositionReducerMarketMetadata,
  logger,
}) {
  const { symbol } = input
  const marketPrice = input.state?.prices?.get(symbol)
  if (!marketPrice || isMarketPriceFresh(marketPrice) !== true) {
    return createRuntimeSkipResult({
      logger,
      symbol,
      reasonCode: "MARKET_PRICE_NOT_FRESH",
      reason: "No LPR decision was made because the current market price is missing or stale.",
      marketPrice,
    })
  }
  const pairConfig = legacyPositionReducerPairs?.[symbol]
  if (!pairConfig) {
    return createRuntimeSkipResult({
      logger,
      symbol,
      reasonCode: "LPR_PAIR_NOT_CONFIGURED",
      reason: `No LPR pair configuration exists for ${symbol}.`,
      marketPrice,
    })
  }
  const metadataResult = await getRuntimeMarketMetadataResult({
    symbol,
    getLegacyPositionReducerMarketMetadata,
    logger,
  })
  if (metadataResult?.ok !== true) {
    return metadataResult
  }
  return toResult({
    data: {
      symbol,
      marketPrice,
      pairConfig,
      marketMetadata: metadataResult.data,
    },
  })
}

function normalizeRuntimeTransitionResult({ result }) {
  if (result?.ok === true || result?.ok === false) {
    return result
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return toResult({
      error: new TypeError("Legacy Position Reducer transition evaluator returned an invalid result"),
    })
  }
  return toResult({ data: result })
}

function resolveRuntimeTransitionReasonCode({ decision, result } = {}) {
  if (decision?.reasonCode) {
    return decision.reasonCode
  }
  return result?.data?.reasonCode ?? null
}

function resolveRuntimeTransitionReason({ decision, result } = {}) {
  if (decision?.explanation) {
    return ensureLprReasonPrefix(decision.explanation)
  }
  if (decision?.reason) {
    return ensureLprReasonPrefix(decision.reason)
  }
  if (result?.data?.reason) {
    return ensureLprReasonPrefix(result.data.reason)
  }
  if (result?.errors?.[0]?.message) {
    return ensureLprReasonPrefix(result.errors[0].message)
  }
  return "REASON: The LPR transition returned without a human-readable decision reason."
}

function createRuntimeTransitionResultDiagnostic({ symbol, result } = {}) {
  const decision = result?.data?.decision
  return {
    message: "LPR_ORDER_TRACE runtime.transition.result",
    symbol,
    reasonCode: resolveRuntimeTransitionReasonCode({
      decision,
      result,
    }),
    reason: resolveRuntimeTransitionReason({
      decision,
      result,
    }),
    result,
  }
}

async function evaluateResolvedRuntimeTransition({ input, context, evaluateTransition, logger }) {
  const { symbol, marketPrice, pairConfig, marketMetadata } = context
  traceLprOrder({
    logger,
    event: {
      message: "LPR_ORDER_TRACE runtime.transition.invoke",
      symbol,
      reason: "A fresh market-price event triggered LPR evaluation for this market.",
      marketPrice: marketPrice.price,
      marketId: marketMetadata.market?.id,
    },
  })
  const result = await evaluateTransition({
    ...input,
    symbol,
    marketPrice,
    marketMetadata,
    pairConfig,
  })
  traceLprOrder({
    logger,
    event: createRuntimeTransitionResultDiagnostic({
      symbol,
      result,
    }),
  })
  return normalizeRuntimeTransitionResult({ result })
}

async function evaluateLegacyPositionReducerRuntimeInput(options) {
  const contextResult = await resolveLegacyPositionReducerRuntimeContext(options)
  if (contextResult?.ok !== true || contextResult.data?.skipped === true) {
    return contextResult
  }
  return evaluateResolvedRuntimeTransition({
    input: options.input,
    context: contextResult.data,
    evaluateTransition: options.evaluateTransition,
    logger: options.logger,
  })
}

async function resolveLegacyPositionReducerSellPlanContext({
  symbol,
  legacyPositionReducerPairs,
  getLegacyPositionReducerMarketMetadata,
}) {
  const pairConfig = legacyPositionReducerPairs?.[symbol]
  if (!pairConfig) {
    return toResult({
      error: new TypeError(`Legacy Position Reducer pair configuration is unavailable for ${symbol}`),
    })
  }
  const marketMetadata = await getLegacyPositionReducerMarketMetadata({ symbol })
  if (!marketMetadata) {
    return toResult({
      error: new TypeError(`Legacy Position Reducer market metadata is unavailable for ${symbol}`),
    })
  }
  return toResult({
    data: {
      pairConfig,
      marketMetadata,
    },
  })
}

function getLegacyPositionReducerSellPlanCycleState({ snapshot }) {
  return snapshot.cycleState
    ? {
      ...snapshot.cycleState,
      status: "ACCUMULATING",
      sellOrderIdentity: null,
      terminalOrderStatus: null,
      terminalReconciled: false,
      profitabilityEligible: null,
    }
    : snapshot.cycleState
}

function createLegacyPositionReducerSellPlanPreview({
  snapshot,
  pairConfig,
  marketMetadata,
  evaluateSellDecision,
}) {
  const cycleState = getLegacyPositionReducerSellPlanCycleState({
    snapshot,
  })
  const { planInput } = snapshot
  const sellDecision = (evaluateSellDecision ?? evaluateLegacyPositionReducerSellDecision)({
    pairConfig,
    marketMetadata,
    cycleState,
    stopState: snapshot.stopState,
    planInput,
  })
  return toResult({
    data: {
      snapshot,
      sellDecision,
    },
  })
}

function resolveLegacyPositionReducerSellPlanPreviewInput({ legacyPositionReducerWorkflow, snapshot } = {}) {
  if (typeof legacyPositionReducerWorkflow.getSellPlanPreviewInput === "function") {
    return legacyPositionReducerWorkflow.getSellPlanPreviewInput({ snapshot })
  }
  if (snapshot.cycleState?.sellOrderIdentity) {
    throw new Error("Legacy Position Reducer active SELL preview requires its durable reservation boundary")
  }
  return snapshot.planInput
}

async function getLegacyPositionReducerSellPlan({
  input,
  legacyPositionReducerWorkflow,
  legacyPositionReducerStopWorkflow,
  legacyPositionReducerPairs,
  getLegacyPositionReducerMarketMetadata,
  getAccountSnapshot,
  getPortfolio,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  evaluateSellDecision,
}) {
  try {
    const { symbol } = input
    const contextResult = await resolveLegacyPositionReducerSellPlanContext({
      symbol,
      legacyPositionReducerPairs,
      getLegacyPositionReducerMarketMetadata,
    })
    if (contextResult?.ok !== true) {
      return contextResult
    }
    const { pairConfig, marketMetadata } = contextResult.data
    const snapshot = await getLegacyPositionReducerRuntimeSnapshot({
      input: {
        ...input,
        symbol,
        marketPrice: typeof input.state?.prices?.get === "function"
          ? input.state.prices.get(symbol)
          : undefined,
        marketMetadata,
        pairConfig,
      },
      legacyPositionReducerWorkflow,
      legacyPositionReducerStopWorkflow,
      getAccountSnapshot,
      getPortfolio,
      isMarketPriceFresh,
      isStopping,
      hasBlockingOpenOrdersForSymbol,
    })
    const planInput = resolveLegacyPositionReducerSellPlanPreviewInput({
      legacyPositionReducerWorkflow,
      snapshot,
    })
    return createLegacyPositionReducerSellPlanPreview({
      snapshot: {
        ...snapshot,
        planInput,
      },
      pairConfig,
      marketMetadata,
      evaluateSellDecision,
    })
  } catch (error) {
    return toResult({ error })
  }
}

export function createLegacyPositionReducerRuntimeEvaluator({
  legacyPositionReducerWorkflow,
  legacyPositionReducerStopWorkflow,
  legacyPositionReducerPairs,
  getLegacyPositionReducerMarketMetadata,
  getAccountSnapshot,
  getPortfolio,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  submitOrder,
  authorizeAction,
  evaluateBuyDecision,
  evaluateSellDecision,
  logger,
} = {}) {
  const traceLogger = logger
  const evaluateTransition = createRuntimeTransitionEvaluator({
    legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow,
    getLegacyPositionReducerMarketMetadata,
    getAccountSnapshot,
    getPortfolio,
    isMarketPriceFresh,
    isStopping,
    hasBlockingOpenOrdersForSymbol,
    submitOrder,
    authorizeAction,
    evaluateBuyDecision,
    evaluateSellDecision,
    logger: traceLogger,
  })
  const evaluate = (input = {}) => evaluateLegacyPositionReducerRuntimeInput({
    input,
    legacyPositionReducerPairs,
    isMarketPriceFresh,
    getLegacyPositionReducerMarketMetadata,
    evaluateTransition,
    logger: traceLogger,
  })
  evaluate.getSellPlan = (input = {}) => getLegacyPositionReducerSellPlan({
    input,
    legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow,
    legacyPositionReducerPairs,
    getLegacyPositionReducerMarketMetadata,
    getAccountSnapshot,
    getPortfolio,
    isMarketPriceFresh,
    isStopping,
    hasBlockingOpenOrdersForSymbol,
    evaluateSellDecision,
  })
  return evaluate
}
