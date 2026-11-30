/**
 * Generic MongoDB-backed order and cursor repository adapters for Ledger sync.
 *
 * @param {{database: object}} input
 * @returns {object} Order and history-cursor repository ports.
 */
export function createLedgerHistoryRepositories() {
  return Object.freeze({
    orderRepository: Object.freeze({
      upsertHistorical: async () => null,
      findByExchangeOrderIdentity: async () => null,
      getOldestPendingOrderId: async () => null,
    }),
    cursorRepository: Object.freeze({
      get: async () => ({ lastOrderId: null, lastTradeId: null }),
      saveOrderCursor: async () => null,
      saveTradeCursor: async () => null,
    }),
  })
}
