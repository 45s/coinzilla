import { createLatestTransitionEvaluator as createAggressiveLatestTransitionEvaluator } from "../../strategies/coin-grabber/aggressive/index.js"
import { createLatestTransitionEvaluator as createConservativeLatestTransitionEvaluator } from "../../strategies/coin-grabber/conservative/index.js"
import { evaluateLegacyPositionReducerTransitionForMarket } from "../../strategies/legacy-position-reducer/index.js"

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
