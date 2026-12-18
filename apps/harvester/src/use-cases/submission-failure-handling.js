/**
 * Shared submission-failure policy used by the live Conservative engine and
 * isolated Scenario Runner executions. Unknown broker outcomes never authorize
 * metadata refresh or a replacement order.
 */
export function classifySubmissionFailure({ order, error } = {}) {
  const definitePostOnlyRejection = error?.outcomeUnknown !== true &&
    order?.type === "LIMIT_MAKER" &&
    error?.code === "POST_ONLY_WOULD_TAKE"
  const definiteFilterRejection = error?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED" &&
    error?.outcomeUnknown !== true
  return {
    definitePostOnlyRejection,
    definiteFilterRejection,
    definiteRejection: definitePostOnlyRejection || definiteFilterRejection,
  }
}

function assertFilterRefreshDependencies({
  order,
  getCurrentMarketMetadata,
  refreshMarketMetadata,
  pause,
} = {}) {
  if (!order?.market?.symbol ||
      typeof getCurrentMarketMetadata !== "function" ||
      typeof refreshMarketMetadata !== "function" ||
      typeof pause !== "function") {
    throw new TypeError("Definite rejection filter refresh requires an order, cache and pause handler")
  }
}

async function requestRejectedMarketFilterRefresh({
  symbol,
  pairs,
  getCurrentMarketMetadata,
  refreshMarketMetadata,
} = {}) {
  try {
    return await refreshMarketMetadata({
      symbol,
      pairConfig: pairs[symbol],
      metadata: getCurrentMarketMetadata({ symbol }),
      force: true,
    })
  } catch (refreshError) {
    return {
      ok: false,
      errors: [refreshError],
    }
  }
}

async function pauseAfterRejectedMarketFilterRefresh({
  symbol,
  refreshed,
  pause,
} = {}) {
  const pauseResult = await pause({
    symbol,
    reason: "EXCHANGE_FILTER_REFRESH_AFTER_REJECTION_FAILED",
    error: refreshed?.errors?.[0],
  })
  if (pauseResult?.ok !== true) {
    throw pauseResult?.errors?.[0] ??
      new Error("Market pause was not acknowledged after exchange-filter refresh failure")
  }
}

function createFailedFilterRefreshResult({ refreshed, symbol } = {}) {
  return {
    ...refreshed,
    ok: false,
    errors: refreshed?.errors?.length > 0
      ? refreshed.errors
      : [new Error(`Exchange filter refresh was not acknowledged for ${symbol}`)],
  }
}

/**
 * Refresh the cached filters only for the symbol whose broker submission was
 * definitely rejected. A failed refresh pauses that market and fails closed.
 */
export async function refreshFiltersAfterDefiniteBrokerRejection({
  order,
  pairs,
  getCurrentMarketMetadata,
  refreshMarketMetadata,
  pause,
} = {}) {
  assertFilterRefreshDependencies({
    order,
    getCurrentMarketMetadata,
    refreshMarketMetadata,
    pause,
  })
  const { symbol } = order.market
  const refreshed = await requestRejectedMarketFilterRefresh({
    symbol,
    pairs,
    getCurrentMarketMetadata,
    refreshMarketMetadata,
  })
  if (refreshed?.ok === true) {
    return refreshed
  }
  await pauseAfterRejectedMarketFilterRefresh({
    symbol,
    refreshed,
    pause,
  })
  return createFailedFilterRefreshResult({
    refreshed,
    symbol,
  })
}
