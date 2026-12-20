import { normalizeStrategyId } from "../domain/strategy-ids.js"
import { compareDecimal } from "@coinzilla/utils"
import {
  createVolatilityProtectionState,
  VOLATILITY_PROTECTION_MODES,
  VOLATILITY_PROTECTION_THRESHOLDS,
} from "../../domain/market/volatility-protection-state.js"

function defer({ symbol, reason, details = {} } = {}) {
  return {
    allowed: false,
    reason,
    details: {
      symbol,
      ...details,
    },
  }
}

function getMarketPauseSubmissionBlocker({
  symbol,
  order,
  purpose,
  strategyPolicy,
  shutdownRecoverySubmission,
  state,
}) {
  const strategySafetyPauseRecoverySell = state.durablePausedMarkets?.has(symbol) === true &&
    strategyPolicy?.isRecoverySell?.({
      order,
      purpose,
    }) === true
  if (state.paused.has(symbol) && !shutdownRecoverySubmission && !strategySafetyPauseRecoverySell) {
    return defer({
      symbol,
      reason: "MARKET_PAUSED",
    })
  }
  return null
}

function getOperatorPauseSubmissionBlocker({ symbol, order, state } = {}) {
  if (state.operatorPausedMarkets.has(symbol) && order.side === "BUY") {
    return defer({
      symbol,
      reason: "OPERATOR_MARKET_PAUSED",
    })
  }
  if (order.side === "BUY" && state.operatorAllBuysPaused === true) {
    return defer({
      symbol,
      reason: "OPERATOR_ALL_BUYS_PAUSED",
    })
  }
  if (order.side === "BUY" && state.operatorBuyPausedMarkets?.has(symbol) === true) {
    return defer({
      symbol,
      reason: "OPERATOR_MARKET_BUYS_PAUSED",
    })
  }
  return null
}

function getOpenOrderSubmissionBlocker({ symbol, strategyId, hasBlockingOpenOrdersForSymbol } = {}) {
  if (hasBlockingOpenOrdersForSymbol({
    symbol,
    strategyId,
  })) {
    return defer({
      symbol,
      reason: "UNOWNED_OPEN_ORDERS_PRESENT",
    })
  }
  return null
}

function getTradingReadinessSubmissionBlocker({
  symbol,
  marketPrice,
  shutdownRecoverySubmission,
  canTrade,
  isMarketPriceFresh,
}) {
  if (!canTrade({ symbol }) && !shutdownRecoverySubmission) {
    return defer({
      symbol,
      reason: "TRADING_DISABLED",
    })
  }
  if (!marketPrice) {
    return defer({
      symbol,
      reason: "MARKET_PRICE_UNAVAILABLE",
    })
  }
  if (!isMarketPriceFresh(marketPrice)) {
    return defer({
      symbol,
      reason: "MARKET_PRICE_STALE",
      details: {
        priceTimestamp: marketPrice.timestamp,
      },
    })
  }
  return null
}

function getSubmissionStateBlocker(context = {}) {
  return getMarketPauseSubmissionBlocker(context) ??
    getOperatorPauseSubmissionBlocker(context) ??
    getOpenOrderSubmissionBlocker(context) ??
    context.strategyPolicy?.getStateBlocker?.(context) ??
    getTradingReadinessSubmissionBlocker(context)
}

function getVolatilitySnapshot({ symbol, getVolatilityData }) {
  try {
    const result = getVolatilityData({ symbol })
    return result?.ok ? result.data : null
  } catch {
    return null
  }
}

function getVolatilitySubmissionBlockerReason({ order, purpose, strategyPolicy, protection, volatility }) {
  const recoverySell = strategyPolicy?.isRecoverySell?.({
      order,
      purpose,
    }) === true
  if (recoverySell) {
    return null
  }
  if (!volatility?.status?.isReady) {
    return "VOLATILITY_DATA_UNAVAILABLE"
  }
  const latestRatio = volatility?.metrics?.volatilityRatio
  const latestRatioProtected = typeof latestRatio === "string" &&
    compareDecimal({
      left: latestRatio,
      right: VOLATILITY_PROTECTION_THRESHOLDS.protectRatio,
    }) >= 0
  if (protection.mode !== VOLATILITY_PROTECTION_MODES.NORMAL || latestRatioProtected) {
    return "VOLATILITY_PROTECTION_ACTIVE"
  }
  return null
}

function getVolatilitySubmissionBlocker(context = {}) {
  const {
    symbol,
    order,
    purpose,
    strategyPolicy,
    state,
    getVolatilityData,
    isVolatilityProtectionEnabledForSymbol,
  } = context
  if (!isVolatilityProtectionEnabledForSymbol(symbol)) {
    return null
  }
  const volatility = getVolatilitySnapshot({
    symbol,
    getVolatilityData,
  })
  const protection = state.volatilityProtection.get(symbol) ??
    createVolatilityProtectionState({ symbol })
  const reason = getVolatilitySubmissionBlockerReason({
    order,
    purpose,
    strategyPolicy,
    protection,
    volatility,
  })
  if (!reason) {
    return null
  }
  return defer({
    symbol,
    reason,
    details: {
      protectionMode: protection.mode,
      volatilityRatio: volatility?.metrics?.volatilityRatio ?? null,
    },
  })
}

function getMarketBookSubmissionBlocker({
  symbol,
  order,
  state,
  isMarketBookFresh,
  isPostOnlyOrderCrossing,
} = {}) {
  if (order.type !== "LIMIT_MAKER") {return null}
  const marketBook = state.books.get(symbol)
  if (!marketBook) {return defer({
      symbol,
      reason: "MARKET_BOOK_UNAVAILABLE",
    })}
  if (!isMarketBookFresh(marketBook)) {
    return defer({
      symbol,
      reason: "MARKET_BOOK_STALE",
      details: {
        bookTimestamp: marketBook.timestamp,
      },
    })
  }
  if (isPostOnlyOrderCrossing({ order,
    marketBook })) {
    return defer({
      symbol,
      reason: "POST_ONLY_WOULD_CROSS",
      details: {
        side: order.side,
        limitPrice: order.limitPrice.amount,
        bestBidPrice: marketBook.bestBidPrice,
        bestAskPrice: marketBook.bestAskPrice,
        bookTimestamp: marketBook.timestamp,
      },
    })
  }
  return null
}

function getAccountSafetySubmissionBlocker({ dependencies, symbol } = {}) {
  const blocker = dependencies.getAccountSafetyBlocker?.()
  if (blocker?.scope !== "ACCOUNT") {
    return null
  }
  return defer({
    symbol,
    reason: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    details: {
      blockerReason: blocker.reason ?? null,
      blockerId: blocker.blockerId ?? null,
    },
  })
}

function isShutdownRecoverySubmission({ dependencies, order, purpose, strategyPolicy } = {}) {
  return dependencies.isShutdownRecoverySubmissionAllowed() &&
    dependencies.isStopping?.() === true &&
    strategyPolicy?.isRecoverySell?.({
      order,
      purpose,
    }) === true
}

function createSubmissionContext({ dependencies, order, purpose, ownership, strategyId, symbol, shutdownRecoverySubmission, strategyPolicy } = {}) {
  return {
    symbol,
    order,
    purpose,
    ownership,
    strategyId,
    dependencies,
    shutdownRecoverySubmission,
    strategyPolicy,
    marketPrice: dependencies.state.prices.get(symbol),
    state: dependencies.state,
    hasBlockingOpenOrdersForSymbol: dependencies.hasBlockingOpenOrdersForSymbol,
    canTrade: dependencies.canTrade,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    getVolatilityData: dependencies.getVolatilityData,
    isVolatilityProtectionEnabledForSymbol: dependencies.isVolatilityProtectionEnabledForSymbol,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    isPostOnlyOrderCrossing: dependencies.isPostOnlyOrderCrossing,
  }
}

function getStrategySubmissionContext({ dependencies, ownership } = {}) {
  let strategyId = ownership?.strategyId ?? dependencies.strategyId
  try {
    strategyId = normalizeStrategyId({
      strategyId,
      errorMessage: "Submission gate requires a supported strategy identity",
    })
  } catch {
    return {
      strategyId: undefined,
      strategyPolicy: undefined,
    }
  }
  return {
    strategyId,
    strategyPolicy: dependencies.strategySubmissionPolicies?.[strategyId],
  }
}

function getStrategyAdmissionBlocker({
  dependencies,
  order,
  purpose,
  ownership,
  symbol,
}) {
  const { strategyId, strategyPolicy } = getStrategySubmissionContext({
    dependencies,
    ownership,
  })
  if (purpose !== null && purpose !== undefined && !strategyPolicy) {
    return {
      blocker: defer({
        symbol,
        reason: "STRATEGY_SUBMISSION_POLICY_UNAVAILABLE",
      }),
    }
  }
  const policyContext = {
    dependencies,
    strategyId,
    order,
    purpose,
    ownership,
    symbol,
    state: dependencies.state,
    strategyPolicy,
  }
  const strategyStopBlocker = strategyPolicy?.getStopAdmissionBlocker?.(policyContext)
  if (strategyStopBlocker) {
    return { blocker: strategyStopBlocker }
  }
  const shutdownRecoverySubmission = isShutdownRecoverySubmission({
    dependencies,
    order,
    purpose,
    strategyPolicy,
  })
  const shutdownBlocker = strategyPolicy?.getShutdownSubmissionBlocker?.({
    dependencies,
    order,
    symbol,
    shutdownRecoverySubmission,
  }) ?? null
  if (shutdownBlocker) {
    return { blocker: shutdownBlocker }
  }
  return {
    strategyId,
    strategyPolicy,
    shutdownRecoverySubmission,
  }
}

function getSubmissionGateBlocker({
  dependencies,
  order,
  purpose,
  ownership,
}) {
  const { symbol } = order.market
  const accountBlocker = getAccountSafetySubmissionBlocker({
    dependencies,
    symbol,
  })
  if (accountBlocker) {
    return accountBlocker
  }
  const admission = getStrategyAdmissionBlocker({
    dependencies,
    order,
    purpose,
    ownership,
    symbol,
  })
  if (admission.blocker) {
    return admission.blocker
  }
  const context = createSubmissionContext({
    dependencies,
    order,
    purpose,
    ownership,
    symbol,
    strategyId: admission.strategyId,
    shutdownRecoverySubmission: admission.shutdownRecoverySubmission,
    strategyPolicy: admission.strategyPolicy,
  })
  return getSubmissionStateBlocker(context) ??
    getVolatilitySubmissionBlocker(context) ??
    getMarketBookSubmissionBlocker(context) ??
    { allowed: true }
}

export function createSubmissionGate(dependencies = {}) {
  return (submission = {}) => getSubmissionGateBlocker({
    dependencies,
    ...submission,
  })
}
