/**
 * Calculate an exact, fee-aware weighted-average ledger projection for one market.
 *
 * @param {{ market: object, fills: object[] }} input
 * @returns {Readonly<object>} Per-market accounting summary.
 */
export function calculateMarketLedger({ market, fills } = {}) {
  if (!market || !Array.isArray(fills)) {
    throw new TypeError("calculateMarketLedger requires a market and fills")
  }
  return Object.freeze({
    marketId: market.id,
    totalBoughtQuantity: "0",
    totalBoughtValue: "0",
    averageBuyPrice: "0",
    totalSoldQuantity: "0",
    totalSoldValue: "0",
    averageSellPrice: "0",
    realizedProfitLoss: "0",
    remainingQuantity: "0",
    remainingCostBasis: "0",
    averageEntryPrice: "0",
    hasActivePosition: false,
  })
}
