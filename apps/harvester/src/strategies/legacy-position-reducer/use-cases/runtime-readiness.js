import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { emitSafeOrderDiagnostic } from "../../../application/logging/emit-safe-order-diagnostic.js"

export function ensureLprReasonPrefix(reason) {
  if (typeof reason !== "string" || !reason.trim()) {
    return reason
  }
  return reason.startsWith("REASON: ") ? reason : `REASON: ${reason}`
}

export function traceLprOrder({ logger, event } = {}) {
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

export function isMarketPaused({ state, symbol }) {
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

export function createLprReadinessSnapshot({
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

export function createRuntimeAdmissionState({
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
