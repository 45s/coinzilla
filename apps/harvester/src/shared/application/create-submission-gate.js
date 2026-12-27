import { normalizeStrategyId } from "../domain/strategy-ids.js"
import { compareDecimal } from "@coinzilla/utils"
import {
  createVolatilityProtectionState,
  VOLATILITY_PROTECTION_MODES,
  VOLATILITY_PROTECTION_THRESHOLDS,
} from "../../domain/market/volatility-protection-state.js"

function defer({ symbol, reason, explanation, details = {} } = {}) {
  if (typeof explanation !== "string" || !explanation.startsWith("REASON: ")) {
    throw new TypeError("A blocked submission requires a human-readable REASON explanation.")
  }
  return {
    allowed: false,
    reason,
    explanation,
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
      explanation: `REASON: ${order.side} submission blocked because market ${symbol} is paused; the strategy cannot place another order until the safety pause is cleared.`,
    })
  }
  return null
}

function getOperatorPauseSubmissionBlocker({ symbol, order, state } = {}) {
  if (state.operatorPausedMarkets.has(symbol) && order.side === "BUY") {
    return defer({
      symbol,
      reason: "OPERATOR_MARKET_PAUSED",
      explanation: `REASON: BUY submission blocked because the operator pause is active for market ${symbol}.`,
    })
  }
  if (order.side === "BUY" && state.operatorAllBuysPaused === true) {
    return defer({
      symbol,
      reason: "OPERATOR_ALL_BUYS_PAUSED",
      explanation: "REASON: BUY submission blocked because the operator has paused BUY placement across all markets.",
    })
  }
  if (order.side === "BUY" && state.operatorBuyPausedMarkets?.has(symbol) === true) {
    return defer({
      symbol,
      reason: "OPERATOR_MARKET_BUYS_PAUSED",
      explanation: `REASON: BUY submission blocked because the operator BUY pause is active for market ${symbol}.`,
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
      explanation: `REASON: Submission blocked because one or more open orders for ${symbol} are not safely attributable to strategy ${strategyId}; a new order could conflict with existing exchange exposure.`,
    })
  }
  return null
}

function getTradingReadinessSubmissionBlocker({
  symbol,
  order,
  marketPrice,
  shutdownRecoverySubmission,
  canTrade,
  isMarketPriceFresh,
}) {
  if (!canTrade({ symbol }) && !shutdownRecoverySubmission) {
    return defer({
      symbol,
      reason: "TRADING_DISABLED",
      explanation: `REASON: ${order.side} submission blocked because trading is disabled for market ${symbol}.`,
    })
  }
  if (!marketPrice) {
    return defer({
      symbol,
      reason: "MARKET_PRICE_UNAVAILABLE",
      explanation: `REASON: ${order.side} submission blocked because no current market price is available for ${symbol}; price-dependent safety checks cannot run.`,
    })
  }
  if (!isMarketPriceFresh(marketPrice)) {
    return defer({
      symbol,
      reason: "MARKET_PRICE_STALE",
      explanation: `REASON: ${order.side} submission blocked because market price timestamp ${marketPrice.timestamp} failed the configured freshness predicate.`,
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
    return {
      reason: "VOLATILITY_DATA_UNAVAILABLE",
      explanation: `REASON: ${order.side} submission blocked because volatility protection data is not ready; the strategy cannot prove that current market volatility is within the allowed range.`,
    }
  }
  const latestRatio = volatility?.metrics?.volatilityRatio
  const latestRatioProtected = typeof latestRatio === "string" &&
    compareDecimal({
      left: latestRatio,
      right: VOLATILITY_PROTECTION_THRESHOLDS.protectRatio,
    }) >= 0
  if (protection.mode !== VOLATILITY_PROTECTION_MODES.NORMAL || latestRatioProtected) {
    return {
      reason: "VOLATILITY_PROTECTION_ACTIVE",
      explanation: `REASON: ${order.side} submission blocked because volatility protection is active (mode=${protection.mode}, volatilityRatio=${latestRatio ?? "unavailable"}, protectRatioThreshold=${VOLATILITY_PROTECTION_THRESHOLDS.protectRatio}).`,
    }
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
  const blocker = getVolatilitySubmissionBlockerReason({
    order,
    purpose,
    strategyPolicy,
    protection,
    volatility,
  })
  if (!blocker) {
    return null
  }
  return defer({
    symbol,
    reason: blocker.reason,
    explanation: blocker.explanation,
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
      explanation: `REASON: ${order.side} post-only submission blocked because no market book is available for ${symbol}; the engine cannot prove that the limit price will not execute immediately.`,
    })}
  if (!isMarketBookFresh(marketBook)) {
    return defer({
      symbol,
      reason: "MARKET_BOOK_STALE",
      explanation: `REASON: ${order.side} post-only submission blocked because market book timestamp ${marketBook.timestamp} failed the configured freshness predicate.`,
      details: {
        bookTimestamp: marketBook.timestamp,
      },
    })
  }
  if (isPostOnlyOrderCrossing({ order,
    marketBook })) {
    const oppositePrice = order.side === "BUY"
      ? marketBook.bestAskPrice
      : marketBook.bestBidPrice
    const crossingPredicate = order.side === "BUY"
      ? "limit price is greater than or equal to the best ask"
      : "limit price is less than or equal to the best bid"
    return defer({
      symbol,
      reason: "POST_ONLY_WOULD_CROSS",
      explanation: `REASON: ${order.side} post-only submission blocked because limit price ${order.limitPrice.amount} would cross opposite best price ${oppositePrice}; the crossing predicate (${crossingPredicate}) is true.`,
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

function getAccountSafetySubmissionBlocker({ dependencies, symbol, order } = {}) {
  const blocker = dependencies.getAccountSafetyBlocker?.()
  if (blocker?.scope !== "ACCOUNT") {
    return null
  }
  return defer({
    symbol,
    reason: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    explanation: `REASON: ${order.side} submission blocked by account safety rule ${blocker.reason ?? "withheld"} (blockerId=${blocker.blockerId ?? "unavailable"}); account-level safety admission is closed.`,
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
    // Keep unresolved identity explicit without creating an undefined payload
    // property that cannot be persisted by the lossless Journal.
    return {
      strategyIdentityUnavailable: true,
    }
  }
  return {
    strategyId,
    strategyPolicy: dependencies.strategySubmissionPolicies?.[strategyId],
  }
}

function getStrategyIdentityUnavailableBlocker({ symbol, order } = {}) {
  return defer({
    symbol,
    reason: "STRATEGY_IDENTITY_UNAVAILABLE",
    explanation: `REASON: ${order.side} submission blocked because the request has no supported strategy identity; ownership-specific admission and order attribution cannot be proven.`,
  })
}

function getStrategySubmissionPolicyUnavailableBlocker({
  symbol,
  order,
  strategyId,
  ownership,
  dependencies,
} = {}) {
  const unresolvedStrategyId = strategyId ?? ownership?.strategyId ?? dependencies.strategyId ?? "unknown"
  return defer({
    symbol,
    reason: "STRATEGY_SUBMISSION_POLICY_UNAVAILABLE",
    explanation: `REASON: ${order.side} submission blocked because no submission policy is registered for strategy ${unresolvedStrategyId}; ownership-specific admission cannot be validated.`,
  })
}

function getStrategyPolicyAdmission({
  dependencies,
  order,
  purpose,
  ownership,
  symbol,
  strategyId,
  strategyPolicy,
} = {}) {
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

function getStrategyAdmissionBlocker({
  dependencies,
  order,
  purpose,
  ownership,
  symbol,
}) {
  const strategyContext = getStrategySubmissionContext({
    dependencies,
    ownership,
  })
  if (strategyContext.strategyIdentityUnavailable === true) {
    return {
      blocker: getStrategyIdentityUnavailableBlocker({
        symbol,
        order,
      }),
    }
  }
  const { strategyId, strategyPolicy } = strategyContext
  if (purpose !== null && purpose !== undefined && !strategyPolicy) {
    return {
      blocker: getStrategySubmissionPolicyUnavailableBlocker({
        symbol,
        order,
        strategyId,
        ownership,
        dependencies,
      }),
    }
  }
  return getStrategyPolicyAdmission({
    dependencies,
    order,
    purpose,
    ownership,
    symbol,
    strategyId,
    strategyPolicy,
  })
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
    order,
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
