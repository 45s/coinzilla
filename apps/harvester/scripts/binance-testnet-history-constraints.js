export const MAX_BINANCE_HISTORY_LIMIT = 1000

/**
 * Check the inclusive limit supported by Binance Spot history endpoints.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidBinanceHistoryLimit(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_BINANCE_HISTORY_LIMIT
}
