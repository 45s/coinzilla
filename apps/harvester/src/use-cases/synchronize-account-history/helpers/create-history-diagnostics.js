/** Build an immutable snapshot of exchange-history synchronization progress. */

const FAILURE_STRING_FIELDS = Object.freeze([
  ["market", 100],
  ["historyType", 100],
  ["failureStage", 100],
  ["pageCursor", 200],
  ["brokerOrderId", 200],
  ["clientOrderId", 200],
  ["tradeId", 200],
  ["field", 128],
  ["marketId", 200],
  ["existingBrokerOrderId", 200],
  ["incomingBrokerOrderId", 200],
  ["existingValue", 128],
  ["incomingValue", 128],
  ["existingSource", 128],
  ["incomingSource", 128],
  ["reconciliationDecision", 32],
  ["lastPersistedOrderId", 200],
  ["lastPersistedOrderMarket", 100],
  ["lastPersistedTradeId", 200],
  ["errorName", 200],
  ["errorCode", 200],
  ["causeName", 200],
  ["stackLocation", 300],
])

const FAILURE_BOOLEAN_FIELDS = Object.freeze([
  "recoverable",
  "coverageIncomplete",
  "retryable",
])

function createSafeHistoryFailure(failure = {}) {
  const safe = {}
  for (const [field, maximumLength] of FAILURE_STRING_FIELDS) {
    if (typeof failure[field] === "string") {
      safe[field] = failure[field].slice(0, maximumLength)
    }
  }
  for (const field of FAILURE_BOOLEAN_FIELDS) {
    if (typeof failure[field] === "boolean") {
      safe[field] = failure[field]
    }
  }
  for (const field of ["durationMs", "marketDurationMs"]) {
    if (Number.isFinite(failure[field]) && failure[field] >= 0) {
      safe[field] = failure[field]
    }
  }
  if (Number.isSafeInteger(failure.recordIndex) && failure.recordIndex > 0) {
    safe.recordIndex = failure.recordIndex
  }
  return Object.freeze(safe)
}

export function createHistoryDiagnostics({ state = {}, historyPagesComplete } = {}) {
  const failures = Object.freeze((Array.isArray(state.failures) ? state.failures : []).map(createSafeHistoryFailure))
  const readArray = (value) => Object.freeze(Array.isArray(value) ? [...value] : [])
  const pagesComplete = historyPagesComplete === true && failures.length === 0
  return Object.freeze({
    historyScope: "CONFIGURED_MARKETS",
    marketsAttempted: readArray(state.marketsAttempted),
    orderMarketsQueried: readArray(state.orderMarketsQueried),
    fillMarketsQueried: readArray(state.fillMarketsQueried),
    marketsQueried: readArray(state.marketsQueried),
    marketsFailed: readArray(state.marketsFailed),
    currentMarket: state.currentMarket,
    lastPersistedOrderId: state.lastPersistedOrderId,
    lastPersistedOrderMarket: state.lastPersistedOrderMarket,
    lastPersistedTradeId: state.lastPersistedTradeId,
    lastExecutedAt: state.lastExecutedAt,
    orderPagesChecked: state.orderPagesChecked,
    fillPagesChecked: state.fillPagesChecked,
    ordersObserved: state.ordersObserved,
    ordersPersisted: state.ordersPersisted,
    fillsObserved: state.fillsObserved,
    fillsPersisted: state.fillsPersisted,
    ...(state.openOrdersSnapshotAvailable === false ? { openOrdersSnapshotAvailable: false } : {}),
    requestCount: state.requestCount,
    failureCount: failures.length,
    failures,
    historyPagesComplete: pagesComplete,
    marketHistoryPagesComplete: pagesComplete,
    marketUniverseComplete: false,
    retentionCoverageConfirmed: false,
    complete: false,
  })
}
