import {
  UNRESOLVED_BUY_STATUSES,
  UNRESOLVED_SELL_STATUSES,
  getOrderOwnership,
  getMarketOrderOwnershipEvidence,
  getBuyEvidenceSignatureFromState,
} from "./shutdown-safety-order-evidence.js"

const RECOVERY_COVERAGE_DIAGNOSTIC_FIELDS = Object.freeze([
  "reason",
  "decisionReasonCode",
  "decisionReason",
  "errorCode",
  "errorMessage",
  "errorContext",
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

export function createMarketSafetyDiagnostics({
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

