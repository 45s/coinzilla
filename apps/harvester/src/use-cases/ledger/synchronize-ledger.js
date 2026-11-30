/**
 * Coordinate one-shot broker-history synchronization for isolated accounts.
 *
 * @param {object} dependencies
 * @returns {{synchronize: (input: object) => Promise<object>, getStatus: (input: object) => Promise<object|null>}}
 */
export function createLedgerSynchronization() {
  return Object.freeze({
    synchronize: async () => ({
      status: "failed",
      code: "LEDGER_SYNCHRONIZATION_NOT_IMPLEMENTED",
    }),
    getStatus: async () => null,
  })
}
