import { TRADING_ENVIRONMENTS } from "../../src/domain/trading-environment.js"
import { normalizeBinanceSpotSymbol } from "../../src/domain/binance-market-symbol.js"

/**
 * Normalize and validate an operator-entered Binance Spot market symbol.
 *
 * @param {unknown} value - Raw terminal input.
 * @returns {string} Uppercase symbol containing 5–20 ASCII letters or digits.
 * @throws {TypeError} If the input is not a supported symbol.
 */
export function normalizeSymbolInput(value) {
  return normalizeBinanceSpotSymbol(value)
}

/**
 * Normalize the Binance environment used only for public metadata retrieval.
 *
 * @param {unknown} value - Raw exchange environment.
 * @returns {"testnet"|"live"} Selected metadata environment.
 * @throws {TypeError} If the environment is not testnet or live.
 */
export function normalizeTradingEnvironment(value) {
  if (typeof value !== "string") {
    throw new TypeError("environment must be either testnet or live")
  }
  const environment = value.trim().toLowerCase()
  if (environment !== TRADING_ENVIRONMENTS.TESTNET && environment !== TRADING_ENVIRONMENTS.LIVE) {
    throw new TypeError("environment must be either testnet or live")
  }
  return environment
}
