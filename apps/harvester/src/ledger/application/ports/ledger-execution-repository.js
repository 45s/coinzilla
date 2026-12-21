const METHODS = Object.freeze([
  "upsertExecution",
  "listExecutions",
  "saveSyncStatus",
  "getSyncStatus",
])

/**
 * Validate the application-owned immutable Ledger execution and sync-status port.
 *
 * @param {{repository: object}} input
 * @returns {object}
 */
export function assertLedgerExecutionRepository({ repository } = {}) {
  for (const method of METHODS) {
    if (typeof repository?.[method] !== "function") {
      throw new TypeError(`LedgerExecutionRepository must implement ${method}(...)`)
    }
  }
  return repository
}
