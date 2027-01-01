import {
  createLprReadinessSnapshot,
  createRuntimeAdmissionState,
  ensureLprReasonPrefix,
  isMarketPaused,
  traceLprOrder,
} from "./runtime-readiness.js"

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

export async function getLegacyPositionReducerRuntimeSnapshot({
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

export function createLegacyPositionReducerRuntimeSnapshotDiagnostic({ input, snapshot }) {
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

export function traceRuntimeSnapshot({ logger, diagnostic }) {
  traceLprOrder({
    logger,
    event: {
      ...diagnostic,
      message: "LPR_ORDER_TRACE runtime.snapshot",
    },
  })
}
