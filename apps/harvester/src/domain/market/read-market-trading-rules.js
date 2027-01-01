import { Market, TradingRules } from "@coinzilla/entities"

const REQUIRED_RULE_TYPES = Object.freeze([
  "PRICE_INCREMENT",
  "QUANTITY_INCREMENT",
  "MIN_QUANTITY",
  "MIN_NOTIONAL",
])

/** Read canonical exchange metadata without imposing a strategy's financial configuration. */
export function readMarketTradingRules({ symbol, marketMetadata } = {}) {
  if (!marketMetadata || typeof marketMetadata !== "object" || Array.isArray(marketMetadata)) {
    throw new TypeError("Market metadata must be an object")
  }
  const { market, tradingRules, supportedOrderTypes, unvalidatedConstraints } = marketMetadata
  if (!(market instanceof Market)) {
    throw new TypeError("Market metadata must contain a canonical Market")
  }
  if (market.symbol !== symbol.trim().toUpperCase()) {
    throw new Error(`Market metadata symbol does not match configured pair ${symbol}`)
  }
  if (!(tradingRules instanceof TradingRules) || tradingRules.market.id !== market.id) {
    throw new TypeError("Market metadata must contain TradingRules for the same Market")
  }
  if (!Array.isArray(supportedOrderTypes)) {
    throw new TypeError("Market metadata supportedOrderTypes must be an array")
  }
  if (!Array.isArray(unvalidatedConstraints)) {
    throw new TypeError("Market metadata unvalidatedConstraints must be an array")
  }
  const constraints = new Map(tradingRules.constraints.map((item) => [item.type, item]))
  for (const type of REQUIRED_RULE_TYPES) {
    const constraint = constraints.get(type)
    if (!constraint || constraint.status !== "SUPPORTED") {
      throw new Error(`Required exchange trading rule is unavailable: ${type} for ${symbol}`)
    }
  }
  return {
    market,
    tradingRules,
    supportedOrderTypes,
    unvalidatedConstraints,
    constraints,
  }
}
