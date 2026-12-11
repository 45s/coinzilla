import { createAggressiveLatestTransitionEvaluator } from "./strategies/coin-grabber-aggressive/create-latest-transition-evaluator.js"
import { createConservativeLatestTransitionEvaluator } from "./strategies/coin-grabber-conservative/create-latest-transition-evaluator.js"
import { evaluateLegacyPositionReducerTransitionForMarket } from "./strategies/recovery-seller/evaluate-transition-for-market.js"

export function createLatestTransitionEvaluator(dependencies = {}) {
  const evaluateAggressive = createAggressiveLatestTransitionEvaluator(dependencies)
  const evaluateConservative = createConservativeLatestTransitionEvaluator({
    ...dependencies,
    evaluateLatestTransition: (options) => evaluateConservative(options),
  })
  return async function evaluateLatestTransition(options = {}) {
    if (dependencies.aggressivePairs?.[options.symbol]?.enabled === true) {
      return evaluateAggressive(options)
    }
    const conservativeResult = await evaluateConservative(options)
    return evaluateLegacyPositionReducerTransitionForMarket({
      dependencies,
      options,
      conservativeResult,
    })
  }
}
