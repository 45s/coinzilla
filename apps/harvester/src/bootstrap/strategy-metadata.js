import { StrategyId, normalizeStrategyId } from "../../shared/domain/strategy-ids.js"

// Read-only presentation metadata. This registry must never participate in strategy policy or execution decisions.
export const strategyMetadataById = Object.freeze({
  [StrategyId.COIN_GRABBER]: Object.freeze({
    displayName: "Coin Grabber",
    logMarker: "🟡 CG",
  }),
  [StrategyId.COIN_GRABBER_AGGRESSIVE]: Object.freeze({
    displayName: "Coin Grabber Aggressive",
    logMarker: "🟠 GC-A",
  }),
  [StrategyId.LEGACY_POSITION_REDUCER]: Object.freeze({
    displayName: "Legacy Position Reducer",
    logMarker: "🟣 LPR",
  }),
})

/**
 * Resolve the backend-owned display name while preserving the stored strategy ID.
 * Historical aliases are accepted only for display; callers must not rewrite persisted facts.
 */
export function getStrategyDisplayName({ strategyId } = {}) {
  try {
    const canonicalStrategyId = normalizeStrategyId({ strategyId })
    return strategyMetadataById[canonicalStrategyId]?.displayName ?? null
  } catch {
    return null
  }
}

export const strategyLogMarkers = Object.freeze(
  Object.fromEntries(
    Object.entries(strategyMetadataById).map(([strategyId, strategyMetadata]) => [
      strategyId,
      strategyMetadata.logMarker,
    ]),
  ),
)
