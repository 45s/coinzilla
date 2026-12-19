const METHODS = Object.freeze([
  "upsertHistorical",
  "findByExchangeOrderIdentity",
  "getOldestPendingOrderId",
  "listPendingOrders",
  "applyFillPage",
  "canRemoveReconciledTerminalOrder",
  "removeReconciledTerminalOrder",
])

/**
 * Validate the application-owned Ledger historical-order repository port.
 *
 * @param {{repository: object}} input
 * @returns {object}
 */
export function assertLedgerOrderHistoryRepository({ repository } = {}) {
  for (const method of METHODS) {
    if (typeof repository?.[method] !== "function") {
      throw new TypeError(`LedgerOrderHistoryRepository must implement ${method}(...)`)
    }
  }
  return repository
}
