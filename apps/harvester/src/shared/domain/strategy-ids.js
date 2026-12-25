const LEGACY_STRATEGY_ID_ALIASES = new Map([
  ["RS_recoverySeller", "legacy-position-reducer"],
  ["RS", "legacy-position-reducer"],
  ["recovery-seller", "legacy-position-reducer"],
])

export const StrategyId = Object.freeze({
  COIN_GRABBER: "CG_coinGrabber",
  COIN_GRABBER_AGGRESSIVE: "GC-aggressive",
  LEGACY_POSITION_REDUCER: "legacy-position-reducer",
  // Source-level compatibility only; normalization and all persisted writes use LPR.
  RECOVERY_SELLER: "legacy-position-reducer",
})

/**
 * Normalize a strategy identifier while preserving support for future strategies.
 *
 * Historical Recovery Seller identifiers are accepted only at identity
 * boundaries; callers receive the canonical Legacy Position Reducer ID.
 *
 * @param {object} options
 * @param {unknown} options.strategyId Strategy identifier to normalize.
 * @param {string} [options.errorMessage] Context-specific validation message.
 * @returns {string} Canonical non-empty strategy identifier without surrounding whitespace.
 * @throws {TypeError} If the strategy identifier is missing, blank, or not a string.
 */
export function normalizeStrategyId({
  strategyId,
  errorMessage = "Strategy ID must be a non-empty string",
} = {}) {
  if (typeof strategyId !== "string" || !strategyId.trim()) {
    throw new TypeError(errorMessage)
  }
  const normalized = strategyId.trim()
  return LEGACY_STRATEGY_ID_ALIASES.get(normalized) ?? normalized
}


/** Return whether an optional identifier belongs to the canonical LPR strategy. */
export function isLegacyPositionReducerStrategyId(strategyId) {
  if (typeof strategyId !== "string" || !strategyId.trim()) {
    return false
  }
  return normalizeStrategyId({ strategyId }) === StrategyId.LEGACY_POSITION_REDUCER
}

/** Return whether an identity resolves to a currently registered strategy. */
export function isKnownStrategyId({ strategyId } = {}) {
  try {
    const canonicalStrategyId = normalizeStrategyId({ strategyId })
    return Object.values(StrategyId).includes(canonicalStrategyId)
  } catch {
    return false
  }
}
