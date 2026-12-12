export function resolveLegacyPositionReducerTransitionEvaluator({ canonical, historical } = {}) {
  if (canonical !== undefined && historical !== undefined && canonical !== historical) {
    throw new TypeError(
      "Conflicting evaluateLegacyPositionReducerTransition and historical evaluateRecoverySellerTransition callbacks",
    )
  }
  return canonical ?? historical
}
