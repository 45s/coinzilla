const BINANCE_SPOT_SYMBOL_PATTERN = /^[A-Z0-9]{5,20}$/

/**
 * Check the canonical uppercase Binance Spot market-symbol format.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidBinanceSpotSymbol(value) {
  return typeof value === "string" && BINANCE_SPOT_SYMBOL_PATTERN.test(value)
}

/**
 * Normalize an operator-entered Binance Spot market symbol.
 *
 * @param {unknown} value
 * @returns {string}
 * @throws {TypeError} If the input is not a supported symbol.
 */
export function normalizeBinanceSpotSymbol(value) {
  if (typeof value !== "string") {
    throw new TypeError("symbol must be a string")
  }
  const symbol = value.trim().toUpperCase()
  if (!isValidBinanceSpotSymbol(symbol)) {
    throw new TypeError("symbol must contain 5–20 ASCII letters or digits")
  }
  return symbol
}
