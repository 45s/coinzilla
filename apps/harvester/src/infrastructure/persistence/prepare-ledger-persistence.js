/**
 * Prepare the optional MongoDB-backed Ledger persistence resources.
 *
 * @param {object} input
 * @returns {Promise<object>} Explicitly available or unavailable Ledger persistence.
 */
export async function prepareLedgerPersistence() {
  return Object.freeze({
    available: false,
    code: "LEDGER_MONGODB_NOT_CONFIGURED",
    close: async () => {},
  })
}
