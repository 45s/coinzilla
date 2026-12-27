import { StrategyId, normalizeStrategyId } from "../../../../shared/domain/strategy-ids.js"

function resolveExplicitAggressiveStrategyId({ explicitStrategyId }) {
  try {
    const normalizedStrategyId = normalizeStrategyId({
      strategyId: explicitStrategyId,
    })
    return normalizedStrategyId === StrategyId.COIN_GRABBER_AGGRESSIVE
      ? StrategyId.COIN_GRABBER_AGGRESSIVE
      : undefined
  } catch {
    return undefined
  }
}

function isAggressiveJournalPurpose({ item, matchingOrder, strategyMode }) {
  const purpose = item?.purpose ?? matchingOrder?.purpose
  return (
    purpose === "GRID_BUY" ||
    purpose === "GRID_SELL" ||
    strategyMode === "aggressive"
  )
}

export function resolveAggressiveJournalStrategyId({
  item,
  matchingOrder,
  strategyMode,
} = {}) {
  const explicitStrategyId =
    item?.strategyId ??
    matchingOrder?.strategyId ??
    matchingOrder?.ownership?.strategyId
  if (typeof explicitStrategyId === "string" && explicitStrategyId.trim()) {
    return resolveExplicitAggressiveStrategyId({ explicitStrategyId })
  }
  return isAggressiveJournalPurpose({ item, matchingOrder, strategyMode })
    ? StrategyId.COIN_GRABBER_AGGRESSIVE
    : undefined
}

export function rejectAggressiveJournalReplay() {
  throw new Error("Aggressive journal replay is not supported by this strategy")
}
