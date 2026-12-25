export function resolveLegacyPositionReducerTransitionEvaluator({ canonical, historical } = {}) {
  if (canonical !== undefined && historical !== undefined && canonical !== historical) {
    throw new TypeError(
      "Conflicting canonical LPR evaluator and historical evaluator callback alias",
    )
  }
  return canonical ?? historical
}
