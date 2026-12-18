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
  if (!order?.market?.symbol || typeof getCurrentMarketMetadata !== "function" ||
      typeof refreshMarketMetadata !== "function" || typeof pause !== "function") {
    throw new TypeError("Definite rejection filter refresh requires an order, cache and pause handler")
  }
  const { symbol } = order.market
  let refreshed
  try {
    refreshed = await refreshMarketMetadata({
      symbol,
      pairConfig: pairs[symbol],
      metadata: getCurrentMarketMetadata({ symbol }),
      force: true,
    })
  } catch (refreshError) {
    refreshed = { ok: false, errors: [refreshError] }
  }
  if (!refreshed?.ok) {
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
  return refreshed?.ok === true
    ? refreshed
    : {
        ...refreshed,
        ok: false,
        errors: refreshed?.errors?.length > 0
          ? refreshed.errors
          : [new Error(`Exchange filter refresh was not acknowledged for ${symbol}`)],
      }
}
