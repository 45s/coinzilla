import { normalizeStrategyId, StrategyId } from "../../../../shared/domain/strategy-ids.js"

const UNRESOLVED_BUY_STATUSES = new Set([
  "PENDING",
  "PENDING_SUBMISSION",
  "SUBMISSION_UNKNOWN",
  "UNKNOWN",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
  "OPEN",
  "NEW",
  "PARTIALLY_FILLED",
  "PARTIAL",
])


const UNRESOLVED_SELL_STATUSES = new Set([
  "PENDING",
  "PENDING_SUBMISSION",
  "SUBMISSION_UNKNOWN",
  "UNKNOWN",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
])
function addBlocker({ blockers, reason } = {}) {
  if (typeof reason === "string" && reason.trim() && !blockers.includes(reason)) {
    blockers.push(reason)
  }
}

function getExternalBlockerReason(blocker) {
  if (typeof blocker === "string") {
    return blocker
  }
  return blocker?.reason ?? blocker?.code ?? blocker?.message
}

function addOwnedOrderBlockers({
    state,
    blockers,
    ownedOrders,
    activeOrders,
    ownershipUnverifiedActiveOrders,
  }) {
  const hasUnresolvedOwnedBuy = ownedOrders.some((order) =>
    order.side === "BUY" && UNRESOLVED_BUY_STATUSES.has(order.status))
  const hasActiveOwnedBuy = activeOrders.some((order) => order.side === "BUY")
  if (hasUnresolvedOwnedBuy || hasActiveOwnedBuy) {
    addBlocker({
      blockers,
      reason: "OWNED_BUY_ORDER_UNRESOLVED",
    })
  }
  if (ownedOrders.some((order) =>
    order.side === "SELL" && UNRESOLVED_SELL_STATUSES.has(order.status))) {
    addBlocker({
      blockers,
      reason: "OWNED_SELL_ORDER_UNRESOLVED",
    })
  }
  if (ownedOrders.some((order) =>
    state.recoveryManagedCancellationClientOrderIds.has(order.clientOrderId))) {
    addBlocker({
      blockers,
      reason: "RECOVERY_SELL_CANCELLATION_UNRESOLVED",
    })
  }
  if (ownedOrders.some((order) =>
    state.unrequestedTerminalOrderClientIds.has(order.clientOrderId))) {
    addBlocker({
      blockers,
      reason: "UNREQUESTED_TERMINAL_ORDER_UNRECONCILED",
    })
  }
  if (ownershipUnverifiedActiveOrders.length > 0) {
    addBlocker({
      blockers,
      reason: "ORDER_OWNERSHIP_UNVERIFIED",
    })
  }
}

function addMarketTransitionBlockers({
    state,
    symbol,
    blockers,
  }) {
  const pendingTransitions = [
    [state.replacementIntents, "ORDER_REPLACEMENT_UNRESOLVED"],
    [state.trailingBuyRepriceIntents, "TRAILING_BUY_TRANSITION_UNRESOLVED"],
    [state.shutdownRecoveryReplanSymbols, "RECOVERY_SELL_REPLAN_UNRESOLVED"],
    [state.completedRecoverySellSymbols, "RECOVERY_SELL_COMPLETION_UNRESOLVED"],
    [state.deferredEvaluations, "DEFERRED_EVALUATION_PENDING"],
  ]
  for (const [symbols, reason] of pendingTransitions) {
    if (symbols.has(symbol)) {
      addBlocker({
        blockers,
        reason,
      })
    }
  }
}

function addMarketPauseBlockers({ state, symbol, blockers }) {
  const isPaused = state.durablePausedMarkets?.has(symbol) ||
    (state.paused?.has(symbol) && !state.recoveryManagedPausedMarkets.has(symbol))
  if (isPaused) {
    addBlocker({
      blockers,
      reason: "STRATEGY_SAFETY_PAUSED",
    })
  }
  if (state.recoveryManagedPausedMarkets.has(symbol)) {
    addBlocker({
      blockers,
      reason: "RECOVERY_MANAGED_MARKET_PAUSED",
    })
  }
}

function getOrderOwnership({ state, order } = {}) {
  try {
    return state.registry.getOwnership?.({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
  } catch {
    return undefined
  }
}

function getMarketOrderOwnershipEvidence({ state, symbol } = {}) {
  const marketOrders = state.registry.orders.filter((order) => order.market?.symbol === symbol)
  const orderFacts = marketOrders.map((order) => ({
    order,
    ownership: getOrderOwnership({
      state,
      order,
    }),
  }))
  const isConservativeOwned = ({ ownership } = {}) =>
    typeof ownership?.strategyId === "string" &&
    normalizeStrategyId({ strategyId: ownership.strategyId }) ===
      normalizeStrategyId({ strategyId: StrategyId.COIN_GRABBER })
  const conservativeOwnedOrders = orderFacts
    .filter(isConservativeOwned)
    .map(({ order }) => order)
  const otherStrategyOrderFacts = orderFacts.filter(({ ownership }) =>
    typeof ownership?.strategyId === "string" && !isConservativeOwned({ ownership }))
  const ownershipUnverifiedOrders = orderFacts.filter(({ ownership }) =>
    typeof ownership?.strategyId !== "string" || !ownership.strategyId.trim())
  const activeMarketOrders = state.registry.getActiveOrders()
    .filter((order) => order.market?.symbol === symbol)
  const activeOrderFacts = activeMarketOrders.map((order) => ({
    order,
    ownership: getOrderOwnership({
      state,
      order,
    }),
  }))
  const activeConservativeOwnedOrders = activeOrderFacts
    .filter(isConservativeOwned)
    .map(({ order }) => order)
  const activeOtherStrategyOrderFacts = activeOrderFacts.filter(({ ownership }) =>
    typeof ownership?.strategyId === "string" && !isConservativeOwned({ ownership }))
  const ownershipUnverifiedActiveOrders = activeOrderFacts
    .filter(({ ownership }) =>
      typeof ownership?.strategyId !== "string" || !ownership.strategyId.trim())
    .map(({ order }) => order)
  return {
    marketOrders,
    conservativeOwnedOrders,
    activeConservativeOwnedOrders,
    activeOtherStrategyOrderFacts,
    otherStrategyOrderFacts,
    ownershipUnverifiedOrders,
    ownershipUnverifiedActiveOrders,
  }
}

function getMarketOrderBlockers({ state, symbol, blockers } = {}) {
  const orderEvidence = getMarketOrderOwnershipEvidence({
    state,
    symbol,
  })
  addOwnedOrderBlockers({
    state,
    blockers,
    ownedOrders: orderEvidence.conservativeOwnedOrders,
    activeOrders: orderEvidence.activeConservativeOwnedOrders,
    ownershipUnverifiedActiveOrders: orderEvidence.ownershipUnverifiedActiveOrders,
  })
  addMarketTransitionBlockers({
    state,
    symbol,
    blockers,
  })
  addMarketPauseBlockers({
    state,
    symbol,
    blockers,
  })
}

function getCoverageBlockers({ coverageResult, symbol, blockers } = {}) {
  if (coverageResult?.ok !== true) {
    addBlocker({ blockers,
      reason: "RECOVERY_SELL_COVERAGE_UNVERIFIED" })
    return
  }

  const requestedSymbols = coverageResult.data?.symbols
  if (Array.isArray(requestedSymbols) && !requestedSymbols.includes(symbol)) {
    addBlocker({ blockers,
      reason: "RECOVERY_SELL_COVERAGE_NOT_CHECKED" })
    return
  }
  if (coverageResult.data?.covered === true) {
    return
  }

  const allFindings = coverageResult.data?.findings
  if (!Array.isArray(allFindings)) {
    addBlocker({ blockers,
      reason: "RECOVERY_SELL_COVERAGE_INCOMPLETE" })
    return
  }

  const findings = allFindings.filter((finding) => finding.symbol === symbol)
  if (findings.length === 0 && (
    !Array.isArray(requestedSymbols) || requestedSymbols.length <= 1
  )) {
    addBlocker({ blockers,
      reason: "RECOVERY_SELL_COVERAGE_INCOMPLETE" })
    return
  }

  for (const finding of findings) {
    addBlocker({
      blockers,
      reason: `RECOVERY_SELL_COVERAGE:${finding.reason}`,
    })
  }
}

function getBuyEvidenceSignatureFromState({ state, symbol } = {}) {
  if (!Array.isArray(state.registry?.orders)) {
    return null
  }
  const evidence = state.registry.orders
    .filter((order) => {
      if (order.side !== "BUY" || order.market?.symbol !== symbol) {
        return false
      }
      const ownership = state.registry.getOwnership?.({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return typeof ownership?.strategyId !== "string" ||
        normalizeStrategyId({ strategyId: ownership.strategyId }) ===
          normalizeStrategyId({ strategyId: StrategyId.COIN_GRABBER })
    })
    .map((order) => [
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
      order.executedQuantity?.amount ?? order.executedQuantity ?? null,
    ])
    .sort((...orders) => {
      const [left, right] = orders
      return String(left[0]).localeCompare(String(right[0]))
    })
  return JSON.stringify(evidence)
}

function addLateMarketPriceCoverageBlocker({
  state,
  symbol,
  coverageResult,
  blockers,
} = {}) {
  const marketPriceEventIds = coverageResult?.data?.marketPriceEventIds
  if (!marketPriceEventIds || !Object.hasOwn(marketPriceEventIds, symbol)) {
    return
  }
  const expectedEventId = marketPriceEventIds[symbol]
  const currentEventId = state.marketPriceEventIds?.get(symbol) ?? null
  if (currentEventId === expectedEventId) {
    return
  }
  addBlocker({
    blockers,
    reason: "LATE_MARKET_PRICE_INVALIDATED_RECOVERY_COVERAGE",
  })
}
function addRecoveryCoverageEvidenceBlockers({
  state,
  symbol,
  coverageResult,
  blockers,
} = {}) {
  getCoverageBlockers({
    coverageResult,
    symbol,
    blockers,
  })
  const expectedBuyEvidenceSignature = coverageResult?.data?.buyEvidenceSignature
  if (typeof expectedBuyEvidenceSignature === "string" &&
      getBuyEvidenceSignatureFromState({
        state,
        symbol,
      }) !== expectedBuyEvidenceSignature) {
    addBlocker({
      blockers,
      reason: "LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE",
    })
  }
  addLateMarketPriceCoverageBlocker({
    state,
    symbol,
    coverageResult,
    blockers,
  })
}
const RECOVERY_COVERAGE_DIAGNOSTIC_FIELDS = Object.freeze([
  "reason",
  "activeQuantity",
  "keepQuantity",
  "sellableQuantity",
  "outstandingRecoveryAmount",
  "activeSellCount",
  "committedQuantity",
  "requiredQuantity",
  "requiredPrice",
  "committedPrice",
  "inventoryDisposition",
])

function createOrderIdentityDiagnostic({ order, ownership } = {}) {
  return {
    clientOrderId: order.clientOrderId ?? null,
    brokerOrderId: order.brokerOrderId ?? null,
    side: order.side ?? null,
    status: order.status ?? null,
    strategyId: ownership?.strategyId ?? null,
    purpose: ownership?.purpose ?? null,
    positionId: ownership?.positionId ?? null,
    cycleId: ownership?.cycleId ?? null,
  }
}

function createOrderExecutionDiagnostic({ order } = {}) {
  return {
    originalQuantity: order.originalQuantity?.amount ?? order.quantity?.amount ?? null,
    remainingQuantity: order.remainingQuantity?.amount ?? null,
    executedQuantity: order.executedQuantity?.amount ?? null,
    limitPrice: order.limitPrice?.amount ?? order.price?.amount ?? null,
  }
}

function createOrderDiagnostic({ order, ownership } = {}) {
  return Object.freeze({
    ...createOrderIdentityDiagnostic({
      order,
      ownership,
    }),
    ...createOrderExecutionDiagnostic({
      order,
    }),
  })
}

function createOrderDiagnostics({ state, orders } = {}) {
  return orders.map((order) => createOrderDiagnostic({
    order,
    ownership: getOrderOwnership({
      state,
      order,
    }),
  }))
}

function createMarketOrderDiagnostics({ state, symbol } = {}) {
  const evidence = getMarketOrderOwnershipEvidence({
    state,
    symbol,
  })
  const activeOwnedBuyOrders = createOrderDiagnostics({
    state,
    orders: evidence.activeConservativeOwnedOrders.filter((order) => order.side === "BUY"),
  })
  const activeOwnedSellOrders = createOrderDiagnostics({
    state,
    orders: evidence.activeConservativeOwnedOrders.filter((order) => order.side === "SELL"),
  })
  const activeOtherStrategyOrders = createOrderDiagnostics({
    state,
    orders: evidence.activeOtherStrategyOrderFacts.map(({ order }) => order),
  })
  const unresolvedOwnedBuyOrders = createOrderDiagnostics({
    state,
    orders: evidence.conservativeOwnedOrders.filter((order) =>
      order.side === "BUY" && UNRESOLVED_BUY_STATUSES.has(order.status)),
  })
  const unresolvedOwnedSellOrders = createOrderDiagnostics({
    state,
    orders: evidence.conservativeOwnedOrders.filter((order) =>
      order.side === "SELL" && UNRESOLVED_SELL_STATUSES.has(order.status)),
  })
  const ownershipUnverifiedActiveOrders = createOrderDiagnostics({
    state,
    orders: evidence.ownershipUnverifiedActiveOrders,
  })
  const otherStrategyIds = [...new Set(evidence.otherStrategyOrderFacts
    .map(({ ownership }) => ownership.strategyId))].sort()
  return Object.freeze({
    registeredOrderCount: evidence.marketOrders.length,
    conservativeOwnedOrderCount: evidence.conservativeOwnedOrders.length,
    otherStrategyOrderCount: evidence.otherStrategyOrderFacts.length,
    otherStrategyIds: Object.freeze(otherStrategyIds),
    activeOtherStrategyOrderCount: activeOtherStrategyOrders.length,
    activeOtherStrategyOrders: Object.freeze(activeOtherStrategyOrders.slice(0, 10)),
    ownershipUnverifiedOrderCount: evidence.ownershipUnverifiedOrders.length,
    ownershipUnverifiedActiveOrderCount: ownershipUnverifiedActiveOrders.length,
    activeOwnedBuyCount: activeOwnedBuyOrders.length,
    activeOwnedSellCount: activeOwnedSellOrders.length,
    activeOwnedBuyOrders: Object.freeze(activeOwnedBuyOrders.slice(0, 10)),
    activeOwnedSellOrders: Object.freeze(activeOwnedSellOrders.slice(0, 10)),
    unresolvedOwnedBuyOrders: Object.freeze(unresolvedOwnedBuyOrders.slice(0, 10)),
    unresolvedOwnedSellOrders: Object.freeze(unresolvedOwnedSellOrders.slice(0, 10)),
    ownershipUnverifiedActiveOrders: Object.freeze(ownershipUnverifiedActiveOrders.slice(0, 10)),
    truncatedOrderDiagnosticCount:
      Math.max(0, activeOwnedBuyOrders.length - 10) +
      Math.max(0, activeOwnedSellOrders.length - 10) +
      Math.max(0, activeOtherStrategyOrders.length - 10) +
      Math.max(0, unresolvedOwnedBuyOrders.length - 10) +
      Math.max(0, unresolvedOwnedSellOrders.length - 10) +
      Math.max(0, ownershipUnverifiedActiveOrders.length - 10),
  })
}

function createCurrentMarketPriceDiagnostics({ state, symbol } = {}) {
  const marketPrice = state.prices?.get(symbol)
  return Object.freeze({
    available: Boolean(marketPrice),
    price: marketPrice?.price ?? null,
    timestamp: marketPrice?.timestamp ?? null,
    eventId: state.marketPriceEventIds?.get(symbol) ?? null,
  })
}

function getRecoveryCoverageFindings({ data, symbol } = {}) {
  if (!Array.isArray(data?.findings)) {
    return []
  }
  return data.findings.filter((finding) => finding.symbol === symbol)
}

function createRecoveryCoverageFindingDiagnostic({ finding, symbol } = {}) {
  const details = {}
  for (const field of RECOVERY_COVERAGE_DIAGNOSTIC_FIELDS) {
    if (finding[field] !== undefined) {
      details[field] = finding[field]
    }
  }
  return Object.freeze({
    symbol: finding.symbol ?? symbol,
    ...details,
  })
}

function createRecoveryCoveragePriceEvidence({ state, symbol, data } = {}) {
  const priceEventIds = data?.marketPriceEventIds ?? {}
  const hasCoverageEventId = Object.hasOwn(priceEventIds, symbol)
  const marketPriceEventIdAtCoverage = hasCoverageEventId ? priceEventIds[symbol] : null
  const currentMarketPriceEventId = state.marketPriceEventIds?.get(symbol) ?? null
  return {
    marketPriceEventIdAtCoverage,
    currentMarketPriceEventId,
    marketPriceEventMatches: hasCoverageEventId && marketPriceEventIdAtCoverage !== null
      ? marketPriceEventIdAtCoverage === currentMarketPriceEventId
      : null,
  }
}

function getRecoveryCoverageBuyEvidenceMatch({ state, symbol, data } = {}) {
  const expectedSignature = data?.buyEvidenceSignature
  if (typeof expectedSignature !== "string") {
    return null
  }
  return expectedSignature === getBuyEvidenceSignatureFromState({
    state,
    symbol,
  })
}

function createRecoveryCoverageFailureDiagnostics({ coverageResult, data } = {}) {
  return {
    failureStage: data?.failureStage ?? null,
    failureCode: coverageResult?.errors?.[0]?.code ?? null,
    failureReason: coverageResult?.errors?.[0]?.reason ?? null,
  }
}

function createRecoveryCoverageStatusDiagnostics({ coverageResult, data } = {}) {
  return {
    resultOk: coverageResult?.ok === true,
    covered: data?.covered === true,
  }
}

function createRecoveryCoverageRequestedSymbols({ data } = {}) {
  if (!Array.isArray(data?.symbols)) {
    return Object.freeze([])
  }
  return Object.freeze([...data.symbols])
}

function createRecoveryCoverageOutcomeDiagnostics({ coverageResult, data } = {}) {
  return Object.freeze({
    ...createRecoveryCoverageStatusDiagnostics({
      coverageResult,
      data,
    }),
    ...createRecoveryCoverageFailureDiagnostics({
      coverageResult,
      data,
    }),
    requestedSymbols: createRecoveryCoverageRequestedSymbols({
      data,
    }),
  })
}

function createRecoveryCoverageFindingDiagnostics({ findings, symbol } = {}) {
  return Object.freeze({
    findings: Object.freeze(findings.slice(0, 10).map((finding) =>
      createRecoveryCoverageFindingDiagnostic({
        finding,
        symbol,
      }))),
    truncatedFindingCount: Math.max(0, findings.length - 10),
  })
}

function createRecoveryCoverageDiagnostics({ state, symbol, coverageResult } = {}) {
  const data = coverageResult?.data
  const findings = getRecoveryCoverageFindings({
    data,
    symbol,
  })
  const outcome = createRecoveryCoverageOutcomeDiagnostics({
    coverageResult,
    data,
  })
  const findingDiagnostics = createRecoveryCoverageFindingDiagnostics({
    findings,
    symbol,
  })
  const priceEvidence = createRecoveryCoveragePriceEvidence({
    state,
    symbol,
    data,
  })
  return Object.freeze({
    ...outcome,
    ...findingDiagnostics,
    ...priceEvidence,
    buyEvidenceMatches: getRecoveryCoverageBuyEvidenceMatch({
      state,
      symbol,
      data,
    }),
  })
}

function getStrategyPauseStatus({ state, symbol } = {}) {
  return state.strategySafetyPauseStatuses?.get(symbol) ?? null
}

function getStrategyPauseOrders({ pauseStatus } = {}) {
  if (!Array.isArray(pauseStatus?.unresolvedOrders)) {
    return []
  }
  return pauseStatus.unresolvedOrders
}

function createPauseOrderDiagnostic({ order } = {}) {
  return Object.freeze({
    clientOrderId: order.clientOrderId ?? null,
    brokerOrderId: order.brokerOrderId ?? null,
    status: order.status ?? null,
  })
}

function createPauseStateFlags({ state, symbol } = {}) {
  return Object.freeze({
    inMemoryPaused: state.paused?.has(symbol) === true,
    durablePaused: state.durablePausedMarkets?.has(symbol) === true,
    operatorPaused: state.operatorPausedMarkets?.has(symbol) === true,
    recoveryManagedPaused: state.recoveryManagedPausedMarkets?.has(symbol) === true,
  })
}

function createPauseOutcomeDiagnostics({ pauseStatus } = {}) {
  return {
    reason: pauseStatus?.reason ?? null,
    status: pauseStatus?.status ?? null,
    pauseFactPersisted: pauseStatus?.pauseFactPersisted ?? null,
    pauseEventPublished: pauseStatus?.pauseEventPublished ?? null,
    canceled: pauseStatus?.canceled ?? null,
    reconciled: pauseStatus?.reconciled ?? null,
  }
}

function createPauseOrderDiagnostics({ pauseOrders } = {}) {
  return {
    unresolvedOrderCount: pauseOrders.length,
    unresolvedOrders: Object.freeze(pauseOrders.slice(0, 10).map((order) =>
      createPauseOrderDiagnostic({ order }))),
  }
}

function createPauseBlockerDiagnostics({ pauseStatus } = {}) {
  return {
    blockerPersisted: pauseStatus?.blockerPersisted ?? null,
    blockerId: pauseStatus?.blockerId ?? null,
    incompleteReasonCount: Array.isArray(pauseStatus?.incompleteReasons)
      ? pauseStatus.incompleteReasons.length
      : 0,
  }
}

function createPauseLifecycleEvidence({ pauseStatus, pauseOrders } = {}) {
  return Object.freeze({
    ...createPauseOutcomeDiagnostics({
      pauseStatus,
    }),
    ...createPauseOrderDiagnostics({
      pauseOrders,
    }),
    ...createPauseBlockerDiagnostics({
      pauseStatus,
    }),
  })
}

function createStrategyPauseDiagnostics({ state, symbol } = {}) {
  const pauseStatus = getStrategyPauseStatus({
    state,
    symbol,
  })
  const pauseOrders = getStrategyPauseOrders({
    pauseStatus,
  })
  return Object.freeze({
    ...createPauseStateFlags({
      state,
      symbol,
    }),
    ...createPauseLifecycleEvidence({
      pauseStatus,
      pauseOrders,
    }),
  })
}

function createPendingTransitionDiagnostics({ state, symbol } = {}) {
  return Object.freeze({
    orderReplacement: state.replacementIntents?.has(symbol) === true,
    trailingBuyReprice: state.trailingBuyRepriceIntents?.has(symbol) === true,
    recoverySellReplan: state.shutdownRecoveryReplanSymbols?.has(symbol) === true,
    recoverySellCompletion: state.completedRecoverySellSymbols?.has(symbol) === true,
    deferredEvaluation: state.deferredEvaluations?.has(symbol) === true,
  })
}

function createExternalBlockerDiagnostics({ externalBlockers } = {}) {
  return Object.freeze((externalBlockers ?? [])
    .map((blocker) => {
      if (typeof blocker === "string") {
        return blocker
      }
      return blocker?.reason ?? blocker?.code ?? blocker?.name ?? "EXTERNAL_BLOCKER_UNCLASSIFIED"
    })
    .filter((reason) => typeof reason === "string" && reason.trim()))
}

function createMarketSafetyDiagnostics({
  state,
  symbol,
  reconciliationComplete,
  journalDurable,
  coverageResult,
  externalBlockers,
} = {}) {
  return Object.freeze({
    safetyInputs: Object.freeze({
      shutdownBuyGateActive: state.shutdownBuyGate === true,
      reconciliationComplete: reconciliationComplete === true,
      journalDurable: journalDurable === true,
    }),
    pause: createStrategyPauseDiagnostics({
      state,
      symbol,
    }),
    orders: createMarketOrderDiagnostics({
      state,
      symbol,
    }),
    marketPrice: createCurrentMarketPriceDiagnostics({
      state,
      symbol,
    }),
    pendingTransitions: createPendingTransitionDiagnostics({
      state,
      symbol,
    }),
    recoverySellCoverage: createRecoveryCoverageDiagnostics({
      state,
      symbol,
      coverageResult,
    }),
    externalBlockers: createExternalBlockerDiagnostics({
      externalBlockers,
    }),
  })
}

function getMarketSafetyBlockers({
  state,
  symbol,
  reconciliationComplete,
  journalDurable,
  coverageResult,
  externalBlockers,
} = {}) {
  const blockers = []

  if (state.shutdownBuyGate !== true) {
    addBlocker({
      blockers,
      reason: "CONSERVATIVE_BUY_GATE_INACTIVE",
    })
  }
  if (reconciliationComplete !== true) {
    addBlocker({
      blockers,
      reason: "ORDER_OR_FILL_RECONCILIATION_INCOMPLETE",
    })
  }
  if (journalDurable !== true) {
    addBlocker({
      blockers,
      reason: "JOURNAL_NOT_DURABLE",
    })
  }

  addRecoveryCoverageEvidenceBlockers({
    state,
    symbol,
    coverageResult,
    blockers,
  })
  getMarketOrderBlockers({
    state,
    symbol,
    blockers,
  })

  for (const blocker of externalBlockers ?? []) {
    addBlocker({
      blockers,
      reason: getExternalBlockerReason(blocker),
    })
  }

  return blockers
}

function getEnabledSymbols({ pairs } = {}) {
  return Object.entries(pairs)
    .filter(([, pairConfig]) => pairConfig.enabled === true)
    .map(([symbol]) => symbol)
}

function createInitialSafetyMarkers({ pairs } = {}) {
  return new Map(getEnabledSymbols({ pairs }).map((symbol) => [
    symbol,
    {
      status: "UNSAFE",
      blockers: ["SHUTDOWN_NOT_REQUESTED"],
      diagnostics: null,
      revision: 0,
    },
  ]))
}

function createSafetySnapshot({ state, pairs } = {}) {
  return Object.freeze({
    revision: state.shutdownSafetyRevision,
    markets: Object.freeze(getEnabledSymbols({ pairs }).map((symbol) => {
      const marker = state.shutdownSafetyBySymbol.get(symbol)
      const blockers = marker?.blockers ?? ["SHUTDOWN_SAFETY_NOT_PROVEN"]

      return Object.freeze({
        symbol,
        enabled: pairs[symbol]?.enabled === true,
        status: marker?.status ?? "UNSAFE",
        blockers: Object.freeze([...blockers]),
        diagnostics: marker?.diagnostics ?? null,
        revision: marker?.revision ?? 0,
      })
    })),
  })
}

function createShutdownSafetyRevision({ state, pairs, enabledSymbols } = {}) {
  const notifyRevision = () => {
    state.shutdownSafetyRevision += 1
    return state.shutdownSafetyRevision
  }

  const invalidateShutdownSafety = ({
    symbol,
    symbols: requestedSymbols,
    reason = "NEW_ORDER_EVIDENCE",
  } = {}) => {
    let symbols = enabledSymbols
    if (typeof symbol === "string") {
      symbols = [symbol]
    } else if (Array.isArray(requestedSymbols)) {
      symbols = requestedSymbols
    }

    const revision = notifyRevision()
    for (const targetSymbol of symbols) {
      if (!Object.hasOwn(pairs, targetSymbol)) {
        continue
      }
      state.shutdownSafetyBySymbol.set(targetSymbol, {
        status: "UNSAFE",
        blockers: [reason],
        diagnostics: null,
        revision,
      })
    }
    return revision
  }

  return {
    notifyRevision,
    invalidateShutdownSafety,
  }
}

function createShutdownSafetyAuditor({ state, pairs, enabledSymbols, runTransition, notifyRevision } = {}) {
  return ({ symbol, reconciliationComplete = false, journalDurable = false, coverageResult, externalBlockers = [] } = {}) =>
    runTransition({
      task: async () => {
        const symbols = typeof symbol === "string" ? [symbol] : enabledSymbols
        if (symbols.some((targetSymbol) => !enabledSymbols.includes(targetSymbol))) {
          return {
            ok: false,
            errors: [new Error("Conservative shutdown audit received an unknown market")],
          }
        }

        for (const targetSymbol of symbols) {
          const blockers = getMarketSafetyBlockers({
            state,
            symbol: targetSymbol,
            reconciliationComplete,
            journalDurable,
            coverageResult,
            externalBlockers,
          })
          const diagnostics = createMarketSafetyDiagnostics({
            state,
            symbol: targetSymbol,
            reconciliationComplete,
            journalDurable,
            coverageResult,
            externalBlockers,
          })
          const revision = notifyRevision()
          const status = blockers.length === 0 ? "SAFE_TO_SHUTDOWN" : "UNSAFE"
          state.shutdownSafetyBySymbol.set(targetSymbol, {
            status,
            blockers,
            diagnostics,
            revision,
          })
        }

        return {
          ok: true,
          data: createSafetySnapshot({
            state,
            pairs,
          }),
        }
      },
    })
}

export function createConservativeShutdownSafety({ state, pairs, runTransition } = {}) {
  const enabledSymbols = getEnabledSymbols({ pairs })
  state.shutdownSafetyBySymbol = createInitialSafetyMarkers({ pairs })
  state.shutdownSafetyRevision = 0
  state.shutdownBuyGate = false

  const { notifyRevision, invalidateShutdownSafety } = createShutdownSafetyRevision({
    state,
    pairs,
    enabledSymbols,
  })
  state.invalidateShutdownSafety = invalidateShutdownSafety
  const auditShutdownSafetyTransition = createShutdownSafetyAuditor({
    state,
    pairs,
    enabledSymbols,
    runTransition,
    notifyRevision,
  })
  let shutdownGatePromise = Promise.resolve({ ok: true })
  const beginShutdown = () => {
    if (state.shutdownBuyGate === true) {
      return { ok: true }
    }
    state.shutdownBuyGate = true
    shutdownGatePromise = runTransition({
      task: async () => {
        state.deferredEvaluations.clear()
        invalidateShutdownSafety({ reason: "SHUTDOWN_SAFETY_NOT_PROVEN" })
        return { ok: true }
      },
    })
    return { ok: true }
  }
  const waitForShutdownGate = async () => {
    const result = await shutdownGatePromise
    if (result?.ok === false) {
      throw result.errors?.[0] ?? new Error("Conservative shutdown gate transition failed")
    }
    return result
  }
  const auditShutdownSafety = async (input) => {
    await waitForShutdownGate()
    return auditShutdownSafetyTransition(input)
  }

  return Object.freeze({
    beginShutdown,
    waitForShutdownGate,
    auditShutdownSafety,
    invalidateShutdownSafety,
    getShutdownSafetySnapshot: () => createSafetySnapshot({
      state,
      pairs,
    }),
  })
}
