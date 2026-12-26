import { toResult } from "@coinzilla/utils"

function hasShutdownRecoveryBlocker({ state, symbol } = {}) {
  const marketBlockers = [
    state.durablePausedMarkets?.has(symbol) === true,
    state.operatorPausedMarkets?.has(symbol) === true,
    state.replacementIntents?.has(symbol) === true,
    state.trailingBuyRepriceIntents?.has(symbol) === true,
  ]
  return marketBlockers.some(Boolean) ||
    state.safetyHaltRequired === true ||
    state.accountingFailed === true ||
    state.requiresReconciliation === true
}

function hasPendingManagedCancellation({ state, symbol } = {}) {
  return [...(state.recoveryManagedCancellationClientOrderIds ?? [])].some((clientOrderId) =>
    state.registry.getOrder({ clientOrderId })?.market.symbol === symbol)
}

function canEvaluateShutdownRecoveryThroughManagedPause({ state, symbol, shutdownRecoveryOnly } = {}) {
  if (shutdownRecoveryOnly !== true ||
      state.recoveryManagedPausedMarkets?.has(symbol) !== true) {
    return false
  }
  return !hasShutdownRecoveryBlocker({
    state,
    symbol,
  }) && !hasPendingManagedCancellation({
    state,
    symbol,
  })
}

export function getEvaluationGateResult({ dependencies, symbol, shutdownRecoveryOnly } = {}) {
  const { state, hasBlockingOpenOrdersForSymbol, isStopping, canTrade, isMarketPriceFresh } = dependencies
  if (state.shutdownBuyGate === true && !shutdownRecoveryOnly) {
    return toResult({
      data: {
        skipped: true,
        reason: "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE",
      },
    })
  }
  const recoveryManagedPause = canEvaluateShutdownRecoveryThroughManagedPause({
    state,
    symbol,
    shutdownRecoveryOnly,
  })
  if (state.paused.has(symbol) && !recoveryManagedPause) {
    return toResult({ data: { skipped: true,
      reason: "PAIR_PAUSED" } })
  }
  if (hasBlockingOpenOrdersForSymbol({ symbol })) {
    state.deferredEvaluations.add(symbol)
    return toResult({ data: { skipped: true,
      reason: "UNOWNED_OPEN_ORDER" } })
  }
  if (shutdownRecoveryOnly && isStopping?.() !== true) {
    return toResult({ error: new Error("Shutdown recovery SELL evaluation requires the stopping state") })
  }
  if (!canTrade({ symbol }) && !shutdownRecoveryOnly) {
    state.deferredEvaluations.add(symbol)
    return toResult({ data: { skipped: true,
      reason: "TRADING_NOT_READY" } })
  }
  state.deferredEvaluations.delete(symbol)
  const marketPrice = state.prices.get(symbol)
  if (!marketPrice) {return toResult({ data: { skipped: true,
    reason: "NO_MARKET_PRICE" } })}
  if (!isMarketPriceFresh(marketPrice)) {
    return toResult({ data: { skipped: true,
      reason: "STALE_MARKET_PRICE" } })
  }
  return { marketPrice }
}

