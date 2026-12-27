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

export function restoreOrderState({ data, marketMetadata, durablePausedMarkets, pausedMarkets, strategyReplayAdapters, requireMarket, restoreOrder }) {
  const state = {
    restoredOrders: [],
    restoredOwnerships: [],
    strategyState: strategyReplayAdapters.createOrderRestorationState(),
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
    const ownership = strategyReplayAdapters.createOrderOwnership({ order })
    if (ownership) {
      state.restoredOwnerships.push(ownership)
    }
    strategyReplayAdapters.restoreOrderCancellation({
      order,
      state: state.strategyState,
      latestSubmissionSequenceBySymbolSide,
      durablePausedMarkets,
      pausedMarkets,
    })
  }
  return {
    restoredOrders: state.restoredOrders,
    restoredOwnerships: state.restoredOwnerships,
    ...strategyReplayAdapters.createOrderRestorationResult({ state: state.strategyState }),
  }
}

