/**
 * Expose the smallest read-only broker history port required by the Ledger importer.
 *
 * The runtime does not leak the mutable broker adapter or any order-writing
 * capability to the history synchronization application service.
 *
 * @param {{broker: object}} input
 * @returns {{getCanonicalOrderHistory: Function, getFills: Function}|null}
 */
export function createBrokerHistoryReader({ broker } = {}) {
  if (typeof broker?.getCanonicalOrderHistory !== "function"
    || typeof broker?.getFills !== "function") {
    return null
  }
  return Object.freeze({
    getCanonicalOrderHistory: (input) => broker.getCanonicalOrderHistory(input),
    getFills: (input) => broker.getFills(input),
  })
}
