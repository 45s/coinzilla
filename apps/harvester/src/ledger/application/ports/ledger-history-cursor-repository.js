const METHODS = Object.freeze([
  "get",
  "saveOrderCursor",
  "saveTradeCursor",
  "beginHistoryReconciliation",
  "markHistoryReconciled",
])

/**
 * Validate the application-owned Ledger history-cursor repository port.
 *
 * @param {{repository: object}} input
 * @returns {object}
 */
export function assertLedgerHistoryCursorRepository({ repository } = {}) {
  for (const method of METHODS) {
    if (typeof repository?.[method] !== "function") {
      throw new TypeError(`LedgerHistoryCursorRepository must implement ${method}(...)`)
    }
  }
  return repository
}
