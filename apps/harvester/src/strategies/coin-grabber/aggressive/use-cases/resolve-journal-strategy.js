import { StrategyId, normalizeStrategyId } from "../../../../shared/domain/strategy-ids.js"

export function resolveAggressiveJournalStrategyId({ item, matchingOrder, strategyMode } = {}) {
  const explicitStrategyId = item?.strategyId ?? matchingOrder?.strategyId ?? matchingOrder?.ownership?.strategyId
  if (typeof explicitStrategyId === "string" && explicitStrategyId.trim()) {
    try {
      return normalizeStrategyId({ strategyId: explicitStrategyId }) === StrategyId.COIN_GRABBER_AGGRESSIVE
        ? StrategyId.COIN_GRABBER_AGGRESSIVE
        : undefined
    } catch {
      return undefined
    }
  }
  const purpose = item?.purpose ?? matchingOrder?.purpose
  return purpose === "GRID_BUY" || purpose === "GRID_SELL" || strategyMode === "aggressive"
    ? StrategyId.COIN_GRABBER_AGGRESSIVE
    : undefined
}


export function rejectAggressiveJournalReplay() {
  throw new Error("Aggressive journal replay is not supported by this strategy")
}
