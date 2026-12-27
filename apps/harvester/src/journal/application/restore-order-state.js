import { compareDecimal } from "@coinzilla/utils"

export function createPausedMarketState({ data, stickySafetyBlockers, recoveryCycleEvaluations, marketMetadata, configuredMarketSymbols }) {
  const accountScopedBlockers = stickySafetyBlockers.filter(({ scope }) => scope === "ACCOUNT")
  const accountBlockedSymbols = accountScopedBlockers.length > 0
    ? configuredMarketSymbols({ marketMetadata })
    : []
  if (accountScopedBlockers.length > 0 && accountBlockedSymbols.length === 0) {
    throw new Error("Account-scoped safety blocker cannot be expanded without canonical configured market metadata")
  }
  const durablePausedMarkets = new Set([
    ...data.pausedMarkets.map(({ symbol }) => symbol),
    ...stickySafetyBlockers.filter(({ scope }) => scope !== "ACCOUNT").map(({ symbol }) => symbol),
    ...accountBlockedSymbols,
    ...recoveryCycleEvaluations.filter(({ outcome }) => outcome === "BLOCKED").map(({ symbol }) => symbol),
  ])
  return {
    durablePausedMarkets,
    pausedMarkets: new Set(durablePausedMarkets),
  }
}

function createLatestSubmissionSequenceBySymbolSide({ orders }) {
  const latestSubmissionSequenceBySymbolSide = new Map()
  for (const order of orders) {
    const key = `${order.symbol}:${order.side}`
    const current = latestSubmissionSequenceBySymbolSide.get(key) ?? -1
    latestSubmissionSequenceBySymbolSide.set(key, Math.max(current, order.submissionSequence ?? -1))
  }
  return latestSubmissionSequenceBySymbolSide
}

function pauseDurableMarket({ symbol, durablePausedMarkets, pausedMarkets }) {
  durablePausedMarkets.add(symbol)
  pausedMarkets.add(symbol)
}

function pauseRecoveryManagedMarket({ symbol, state, pausedMarkets }) {
  state.recoveryManagedPausedMarkets.add(symbol)
  pausedMarkets.add(symbol)
}

function markPendingRecoveryCancellation({ order, state, durablePausedMarkets, pausedMarkets }) {
  if (order.cancellationReason === "BUY_FILLED_RECALCULATE_RECOVERY_SELL" && order.side === "SELL") {
    state.replacementIntents.add(order.symbol)
    state.recoveryManagedCancellationClientOrderIds.add(order.clientOrderId)
    pauseRecoveryManagedMarket({
      symbol: order.symbol,
      state,
      pausedMarkets,
    })
    return
  }
  if (order.cancellationReason === "TRAILING_BUY_REPRICE" && order.side === "BUY") {
    state.trailingBuyRepriceIntents.add(order.symbol)
    state.recoveryManagedCancellationClientOrderIds.add(order.clientOrderId)
    pauseRecoveryManagedMarket({
      symbol: order.symbol,
      state,
      pausedMarkets,
    })
    return
  }
  pauseDurableMarket({
    symbol: order.symbol,
    durablePausedMarkets,
    pausedMarkets,
  })
}

function getReplacementSide({ order }) {
  if (order.cancellationReason === "TRAILING_BUY_REPRICE") {
    return "BUY"
  }
  if (order.cancellationReason === "BUY_FILLED_RECALCULATE_RECOVERY_SELL") {
    return "SELL"
  }
  return undefined
}

function markConfirmedRecoveryCancellation({
  order,
  state,
  latestSubmissionSequenceBySymbolSide,
  durablePausedMarkets,
  pausedMarkets,
}) {
  const replacementSide = getReplacementSide({ order })
  if (!replacementSide) {
    pauseDurableMarket({
      symbol: order.symbol,
      durablePausedMarkets,
      pausedMarkets,
    })
    return
  }
  const latestReplacementSequence = latestSubmissionSequenceBySymbolSide.get(
    `${order.symbol}:${replacementSide}`,
  ) ?? -1
  if (order.cancellationSequence <= latestReplacementSequence) {
    return
  }
  if (replacementSide === "BUY") {
    state.trailingBuyRepriceIntents.add(order.symbol)
    state.recoveryManagedCancellationClientOrderIds.add(order.clientOrderId)
  } else {
    state.replacementIntents.add(order.symbol)
  }
  pauseRecoveryManagedMarket({
    symbol: order.symbol,
    state,
    pausedMarkets,
  })
}

function markRecoveryManagedCancellation({
  order,
  state,
  latestSubmissionSequenceBySymbolSide,
  durablePausedMarkets,
  pausedMarkets,
}) {
  if (order.cancellationState === "NONE") {
    state.unrequestedTerminalOrderClientIds.add(order.clientOrderId)
  }
  if (order.cancellationState === "CANCELED" &&
      compareDecimal({
        left: order.cumulativeFillQuantity,
        right: "0",
      }) > 0) {
    pauseDurableMarket({
      symbol: order.symbol,
      durablePausedMarkets,
      pausedMarkets,
    })
  }
  if (["REQUESTED", "UNKNOWN"].includes(order.cancellationState)) {
    markPendingRecoveryCancellation({
      order,
      state,
      durablePausedMarkets,
      pausedMarkets,
    })
    return
  }
  if (order.cancellationState === "CANCELED" &&
      compareDecimal({
        left: order.cumulativeFillQuantity,
        right: "0",
      }) === 0) {
    markConfirmedRecoveryCancellation({
      order,
      state,
      latestSubmissionSequenceBySymbolSide,
      durablePausedMarkets,
      pausedMarkets,
    })
  }
}

export function restoreOrderState({ data, marketMetadata, durablePausedMarkets, pausedMarkets, strategyReplayAdapters, requireMarket, restoreOrder }) {
  const state = {
    restoredOrders: [],
    restoredOwnerships: [],
    replacementIntents: new Set(),
    trailingBuyRepriceIntents: new Set(),
    unrequestedTerminalOrderClientIds: new Set(),
    recoveryManagedPausedMarkets: new Set(),
    recoveryManagedCancellationClientOrderIds: new Set(),
  }
  const latestSubmissionSequenceBySymbolSide = createLatestSubmissionSequenceBySymbolSide({
    orders: data.orders,
  })
  for (const order of data.orders) {
    if (order.submissionOutcome === "REJECTED") {
      continue
    }
    const market = requireMarket({
      marketMetadata,
      symbol: order.symbol,
    })
    state.restoredOrders.push(restoreOrder({
      order,
      market,
    }))
    const ownership = strategyReplayAdapters.createLegacyPositionReducerOrderOwnership({ order })
    if (ownership) {
      state.restoredOwnerships.push(ownership)
    }
    markRecoveryManagedCancellation({
      order,
      state,
      latestSubmissionSequenceBySymbolSide,
      durablePausedMarkets,
      pausedMarkets,
    })
  }
  return state
}

