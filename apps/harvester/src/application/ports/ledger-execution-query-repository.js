const METHODS = Object.freeze([
  "listExecutions",
  "getSyncStatus",
])

/**
 * Validate the read-only Ledger execution query port.
 *
 * @param {{repository: object}} input
 * @returns {object}
 */
export function assertLedgerExecutionQueryRepository({ repository } = {}) {
  for (const method of METHODS) {
    if (typeof repository?.[method] !== "function") {
      throw new TypeError(`LedgerExecutionQueryRepository must implement ${method}(...)`)
    }
  }
  return repository
}
