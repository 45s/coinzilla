import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { emitSafeOrderDiagnostic } from "../../../application/logging/emit-safe-order-diagnostic.js"
import { evaluateLegacyPositionReducerSellDecision } from "../domain/evaluate-sell-decision.js"
import { createSubmissionDiagnostic } from "./transition-policy-diagnostic-data.js"
import { createLegacyPositionReducerTransitionEvaluator } from "./create-transition-evaluator.js"

function ensureLprReasonPrefix(reason) {
  if (typeof reason !== "string" || !reason.trim()) {
    return reason
  }
  return reason.startsWith("REASON: ") ? reason : `REASON: ${reason}`
}

function traceLprOrder({ logger, event } = {}) {
  const reason = ensureLprReasonPrefix(event?.reason)
  emitSafeOrderDiagnostic({
    logger,
    record: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      ...event,
      ...(reason ? {
        reason,
        explanation: reason,
      } : {}),
    },
    level: "debug",
  })
}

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

function isMarketPaused({ state, symbol }) {
  return state.paused?.has(symbol) === true ||
    state.durablePausedMarkets?.has(symbol) === true ||
    state.operatorPausedMarkets?.has(symbol) === true
}

function createLprReconciliationBlockers({
  openOrdersReconciliationResult,
  marketPriceFreshResult,
  requiresReconciliation,
  safetyHaltRequired,
  accountingFailed,
} = {}) {
  const blockers = []
  if (openOrdersReconciliationResult !== false) {
    blockers.push(
      openOrdersReconciliationResult === true
        ? "BLOCKING_OPEN_ORDERS"
        : "OPEN_ORDERS_RECONCILIATION_UNKNOWN",
    )
  }
  if (marketPriceFreshResult !== true) {
    blockers.push(
      marketPriceFreshResult === false
        ? "MARKET_PRICE_STALE"
        : "MARKET_PRICE_FRESHNESS_UNKNOWN",
    )
  }
  if (requiresReconciliation) {
    blockers.push("RECONCILIATION_REQUIRED")
  }
  if (safetyHaltRequired) {
    blockers.push("SAFETY_HALT_REQUIRED")
  }
  if (accountingFailed) {
    blockers.push("ACCOUNTING_FAILED")
  }
  return blockers
}

function createLprReadinessBlockers({
  strategyStopped,
  buyAdmissionBlocked,
  sellAdmissionBlocked,
  marketPaused,
  reconciliationBlockers,
} = {}) {
  const blockers = []
  if (strategyStopped) {
    blockers.push("STRATEGY_STOPPED")
  }
  if (buyAdmissionBlocked) {
    blockers.push("BUY_ADMISSION_BLOCKED")
  }
  if (sellAdmissionBlocked) {
    blockers.push("SELL_ADMISSION_BLOCKED")
  }
  if (marketPaused) {
    blockers.push("MARKET_PAUSED")
  }
  blockers.push(...reconciliationBlockers)
  return blockers
}

function resolveLprAdmissionBlockReason({ blocked, stopState, suppliedReason, side }) {
  if (!blocked) {
    return null
  }
  if (side === "BUY" && stopState?.status === "STOPPED" && stopState?.decision?.explanation) {
    return stopState.decision.explanation
  }
  if (suppliedReason) {
    return suppliedReason
  }
  if (side === "SELL" && stopState?.status === "STOPPED") {
    return "SELL admission is blocked by an independent SELL safety gate; the durable STOP only blocks new BUY spending."
  }
  return `${side} admission is blocked, but the LPR STOP workflow did not provide a reason.`
}

function createLprAdmissionBlockReasons({
  buyAdmissionBlocked,
  sellAdmissionBlocked,
  stopState,
  buyAdmissionBlockedReason,
  sellAdmissionBlockedReason,
} = {}) {
  return {
    buyAdmissionBlockedReason: resolveLprAdmissionBlockReason({
      blocked: buyAdmissionBlocked,
      stopState,
      suppliedReason: buyAdmissionBlockedReason,
      side: "BUY",
    }),
    sellAdmissionBlockedReason: resolveLprAdmissionBlockReason({
      blocked: sellAdmissionBlocked,
      stopState,
      suppliedReason: sellAdmissionBlockedReason,
      side: "SELL",
    }),
  }
}

function createLprReadinessSnapshot({
  state,
  symbol,
  marketPrice,
  strategyStopped,
  buyAdmissionBlocked,
  sellAdmissionBlocked,
  marketPaused,
  stopState,
  buyAdmissionBlockedReason,
  sellAdmissionBlockedReason,
  isMarketPriceFresh,
  hasBlockingOpenOrdersForSymbol,
} = {}) {
  const openOrdersReconciliationResult = hasBlockingOpenOrdersForSymbol({
    symbol,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
  const marketPriceFreshResult = isMarketPriceFresh(marketPrice)
  const openOrdersReconciled = openOrdersReconciliationResult === false
  const requiresReconciliation = state.requiresReconciliation === true
  const safetyHaltRequired = state.safetyHaltRequired === true
  const accountingFailed = state.accountingFailed === true
  const reconciliationBlockers = createLprReconciliationBlockers({
    openOrdersReconciliationResult,
    marketPriceFreshResult,
    requiresReconciliation,
    safetyHaltRequired,
    accountingFailed,
  })
  const readinessBlockers = createLprReadinessBlockers({
    strategyStopped,
    buyAdmissionBlocked,
    sellAdmissionBlocked,
    marketPaused,
    reconciliationBlockers,
  })
  return {
    strategyStopped,
    buyAdmissionBlocked,
    sellAdmissionBlocked,
    marketPaused,
    reconciliationComplete: reconciliationBlockers.length === 0,
    openOrdersReconciled,
    blockingOpenOrdersPresent: openOrdersReconciliationResult === true,
    marketPriceFresh: marketPriceFreshResult === true,
    requiresReconciliation,
    safetyHaltRequired,
    accountingFailed,
    reconciliationBlockers,
    readinessBlockers,
    ...createLprAdmissionBlockReasons({
      buyAdmissionBlocked,
      sellAdmissionBlocked,
      stopState,
      buyAdmissionBlockedReason,
      sellAdmissionBlockedReason,
    }),
  }
}

function createRuntimeAdmissionState({
  stopState,
  legacyPositionReducerStopWorkflow,
  isStopping,
} = {}) {
  return {
    strategyStopped: isStopping() === true,
    buyAdmissionBlocked: stopState?.status === "STOPPED" ||
      legacyPositionReducerStopWorkflow.isBuyAdmissionBlocked() === true,
    sellAdmissionBlocked:
      legacyPositionReducerStopWorkflow.isSellAdmissionBlocked() === true,
    buyAdmissionBlockedReason:
      legacyPositionReducerStopWorkflow.getBuyAdmissionBlockReason?.() ?? null,
    sellAdmissionBlockedReason:
      legacyPositionReducerStopWorkflow.getSellAdmissionBlockReason?.() ?? null,
  }
}

function createRuntimePortfolioDiagnostic({ workflow, getPortfolio } = {}) {
  const portfolioReaderAvailable = typeof workflow.getPortfolio === "function"
  const canonicalPortfolioReaderAvailable = typeof getPortfolio === "function"
  const portfolio = portfolioReaderAvailable ? workflow.getPortfolio() : undefined
  const canonicalPortfolio = canonicalPortfolioReaderAvailable ? getPortfolio() : undefined
  return {
    portfolioReaderAvailable,
    canonicalPortfolioReaderAvailable,
    portfolioStateShared: canonicalPortfolioReaderAvailable && canonicalPortfolio === portfolio,
    portfolioPositionCount: Array.isArray(portfolio?.positions) ? portfolio.positions.length : 0,
    canonicalPortfolioPositionCount: Array.isArray(canonicalPortfolio?.positions)
      ? canonicalPortfolio.positions.length
      : 0,
  }
}

async function getLegacyPositionReducerRuntimeSnapshot({
  input,
  legacyPositionReducerWorkflow,
  legacyPositionReducerStopWorkflow,
  getAccountSnapshot,
  getPortfolio,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
}) {
  const { symbol, state, marketPrice, marketMetadata, pairConfig } = input
  const [accountSnapshot, stopState] = await Promise.all([
    getAccountSnapshot({ symbol }),
    legacyPositionReducerStopWorkflow.getState(),
  ])
  const admissionState = createRuntimeAdmissionState({
    stopState,
    legacyPositionReducerStopWorkflow,
    isStopping,
  })
  const readiness = createLprReadinessSnapshot({
    state,
    symbol,
    marketPrice,
    ...admissionState,
    stopState,
    marketPaused: isMarketPaused({
      state,
      symbol,
    }),
    isMarketPriceFresh,
    hasBlockingOpenOrdersForSymbol,
  })
  const snapshot = legacyPositionReducerWorkflow.getTransitionSnapshot({
    marketMetadata,
    pairConfig,
    accountSnapshot,
    stopState,
    ...readiness,
  })
  return {
    ...snapshot,
    marketId: marketMetadata.market.id,
    ...createRuntimePortfolioDiagnostic({
      workflow: legacyPositionReducerWorkflow,
      getPortfolio,
    }),
  }
}

function readDiagnosticAmount(value) {
  return value?.amount ?? value ?? null
}

function createLegacyPositionReducerPositionDiagnostic({ recoveryPosition }) {
  const position = recoveryPosition?.value ?? recoveryPosition
  if (!position) {
    return null
  }
  return Object.freeze({
    quantity: readDiagnosticAmount(position.quantity),
    spent: readDiagnosticAmount(position.spent),
    quoteNetCashFlow: readDiagnosticAmount(position.quoteNetCashFlow),
  })
}

function createLegacyPositionReducerActiveOrderDiagnostic({ order }) {
  if (!order || typeof order !== "object" || Array.isArray(order)) {
    let entryType = typeof order
    if (order === null) {
      entryType = "null"
    }
    if (Array.isArray(order)) {
      entryType = "array"
    }
    return Object.freeze({
      invalidEntry: true,
      entryType,
    })
  }
  return Object.freeze({
    clientOrderId: order.clientOrderId ?? null,
    side: order.side ?? null,
    status: order.status ?? null,
    executedQuantity: readDiagnosticAmount(order.executedQuantity),
  })
}

function createRuntimeStopStateDiagnostic(snapshot) {
  const decision = snapshot.stopState?.decision ?? {}
  const reason = snapshot.stopState?.status === "STOPPED"
    ? ensureLprReasonPrefix(decision.explanation ??
      decision.reason ??
      "The durable LPR STOP state blocks new BUY spending.")
    : null
  return {
    status: snapshot.stopState?.status ?? null,
    reasonCode: decision.reasonCode ?? null,
    reason: reason ?? null,
  }
}

function resolveRuntimeBuyAdmissionBlockedReason(snapshot) {
  if (snapshot.buyAdmissionBlockedReason) {
    return ensureLprReasonPrefix(snapshot.buyAdmissionBlockedReason)
  }
  if (snapshot.stopState?.decision?.explanation) {
    return ensureLprReasonPrefix(snapshot.stopState.decision.explanation)
  }
  if (snapshot.buyAdmissionBlocked && snapshot.stopState?.status === "STOPPED") {
    return "REASON: The durable LPR STOP state blocks new BUY spending."
  }
  return snapshot.buyAdmissionBlocked
    ? "REASON: BUY admission is blocked, but the LPR STOP workflow did not provide a reason."
    : null
}

function resolveRuntimeSellAdmissionBlockedReason(snapshot) {
  if (snapshot.sellAdmissionBlockedReason) {
    return ensureLprReasonPrefix(snapshot.sellAdmissionBlockedReason)
  }
  if (snapshot.stopState?.decision?.explanation) {
    return ensureLprReasonPrefix(snapshot.stopState.decision.explanation)
  }
  if (snapshot.sellAdmissionBlocked && snapshot.stopState?.status === "STOPPED") {
    return "REASON: The durable LPR STOP state has not verified SELL admission."
  }
  return snapshot.sellAdmissionBlocked
    ? "REASON: SELL admission is blocked, but the LPR STOP workflow did not provide a reason."
    : null
}

function createRuntimeReadinessDiagnostic(snapshot) {
  return {
    openOrdersReconciled: snapshot.openOrdersReconciled,
    blockingOpenOrdersPresent: snapshot.blockingOpenOrdersPresent,
    marketPriceFresh: snapshot.marketPriceFresh,
    requiresReconciliation: snapshot.requiresReconciliation,
    safetyHaltRequired: snapshot.safetyHaltRequired,
    accountingFailed: snapshot.accountingFailed,
    reconciliationBlockers: snapshot.reconciliationBlockers,
    readinessBlockers: snapshot.readinessBlockers,
    buyAdmissionBlockedReason: resolveRuntimeBuyAdmissionBlockedReason(snapshot),
    sellAdmissionBlockedReason: resolveRuntimeSellAdmissionBlockedReason(snapshot),
  }
}

function createRuntimeActiveOrdersDiagnostic(snapshot) {
  const valid = Array.isArray(snapshot.activeOrders)
  const activeOrders = valid ? snapshot.activeOrders : []
  return {
    activeOrders: Object.freeze(activeOrders.map((order) =>
      createLegacyPositionReducerActiveOrderDiagnostic({ order }))),
    activeOrdersValid: valid,
    activeOrderCount: valid ? activeOrders.length : null,
  }
}

function createRuntimeSnapshotAdmissionReason(snapshot) {
  const buyBlocked = snapshot.buyAdmissionBlocked === true
  const sellBlocked = snapshot.sellAdmissionBlocked === true
  const buyReason = resolveRuntimeBuyAdmissionBlockedReason(snapshot)
  const sellReason = resolveRuntimeSellAdmissionBlockedReason(snapshot)
  if (buyBlocked && sellBlocked) {
    return {
      reasonCode: "BUY_AND_SELL_ADMISSION_BLOCKED",
      reason: `REASON: BUY admission is blocked: ${buyReason} SELL admission is blocked: ${sellReason}`,
    }
  }
  if (buyBlocked) {
    return {
      reasonCode: "BUY_ADMISSION_BLOCKED",
      reason: buyReason,
    }
  }
  if (sellBlocked) {
    return {
      reasonCode: "SELL_ADMISSION_BLOCKED",
      reason: sellReason,
    }
  }
  return {
    reasonCode: "NO_ADMISSION_BLOCKER",
    reason: "No LPR admission gate is blocking this evaluation.",
  }
}

function createLegacyPositionReducerRuntimeSnapshotDiagnostic({ input, snapshot }) {
  return Object.freeze({
    message: "Harvester Legacy Position Reducer runtime snapshot",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    marketId: snapshot.marketId ?? input.marketMetadata?.market?.id ?? null,
    portfolioReaderAvailable: snapshot.portfolioReaderAvailable === true,
    canonicalPortfolioReaderAvailable: snapshot.canonicalPortfolioReaderAvailable === true,
    portfolioStateShared: snapshot.portfolioStateShared === true,
    marketPrice: input.marketPrice?.price ?? null,
    cycleState: snapshot.cycleState ?? null,
    recoveryPosition: createLegacyPositionReducerPositionDiagnostic({
      recoveryPosition: snapshot.recoveryPosition,
    }),
    planInput: snapshot.planInput ?? null,
    portfolioPositionCount: snapshot.portfolioPositionCount ?? 0,
    canonicalPortfolioPositionCount: snapshot.canonicalPortfolioPositionCount ?? 0,
    ...createRuntimeActiveOrdersDiagnostic(snapshot),
    marketPaused: snapshot.marketPaused,
    reconciliationComplete: snapshot.reconciliationComplete,
    strategyStopped: snapshot.strategyStopped,
    buyAdmissionBlocked: snapshot.buyAdmissionBlocked,
    sellAdmissionBlocked: snapshot.sellAdmissionBlocked,
    ...createRuntimeSnapshotAdmissionReason(snapshot),
    stopState: createRuntimeStopStateDiagnostic(snapshot),
    readiness: createRuntimeReadinessDiagnostic(snapshot),
  })
}

function traceRuntimeSnapshot({ logger, diagnostic }) {
  traceLprOrder({
    logger,
    event: {
      ...diagnostic,
      message: "LPR_ORDER_TRACE runtime.snapshot",
    },
  })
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

function hasFinalSubmissionOutcome(result) {
  const data = result?.data
  return data?.submitted === true ||
    data?.deferred === true ||
    data?.rejected === true ||
    data?.allowed === false
}

function resolveRuntimeTransitionReasonCode({ decision, result, submissionDiagnostic } = {}) {
  if (submissionDiagnostic) {
    return submissionDiagnostic.reasonCode ?? decision?.reasonCode ?? null
  }
  if (decision?.reasonCode) {
    return decision.reasonCode
  }
  return result?.data?.reasonCode ?? null
}

function resolveRuntimeTransitionReason({ decision, result, submissionDiagnostic } = {}) {
  if (submissionDiagnostic) {
    return ensureLprReasonPrefix(submissionDiagnostic.reason)
  }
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
  const submissionDiagnostic = hasFinalSubmissionOutcome(result)
    ? createSubmissionDiagnostic({
      submission: result,
      lifecycleDecision: decision,
    })
    : null
  const diagnostic = {
    message: "LPR_ORDER_TRACE runtime.transition.result",
    symbol,
    reasonCode: resolveRuntimeTransitionReasonCode({
      decision,
      result,
      submissionDiagnostic,
    }),
    reason: resolveRuntimeTransitionReason({
      decision,
      result,
      submissionDiagnostic,
    }),
    result,
  }
  if (submissionDiagnostic && decision?.reasonCode) {
    diagnostic.policyReasonCode = decision.reasonCode
  }
  if (submissionDiagnostic && (decision?.explanation || decision?.reason)) {
    diagnostic.policyReason = ensureLprReasonPrefix(
      decision.explanation ?? decision.reason,
    )
  }
  return diagnostic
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
