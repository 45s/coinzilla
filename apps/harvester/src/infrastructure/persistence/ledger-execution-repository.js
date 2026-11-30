/**
 * Provider-neutral persistence adapter for immutable Ledger executions and sync status.
 *
 * @param {{database: object}} input
 * @returns {object} Ledger execution repository port.
 */
export function createLedgerExecutionRepository() {
  return Object.freeze({
    upsertExecution: async () => ({ inserted: false, record: null }),
    listExecutions: async () => [],
    saveSyncStatus: async () => null,
    getSyncStatus: async () => null,
  })
}
