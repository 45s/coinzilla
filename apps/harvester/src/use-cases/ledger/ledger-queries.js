/**
 * Build read-only Ledger projections from persisted execution records.
 *
 * @param {object} input
 * @returns {object} Ledger query operations.
 */
export function createLedgerQueries() {
  return Object.freeze({
    getSnapshot: async () => ({
      marketSummaries: [],
      positions: [],
      executions: [],
      syncStatuses: [],
    }),
  })
}
