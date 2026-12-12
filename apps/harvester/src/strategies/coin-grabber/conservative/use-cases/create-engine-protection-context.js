import { createMarketComponentLogger } from "../../../../application/logging/create-market-component-logger.js"
import { makeVolatilityProtectionWorkflow } from "../../../../use-cases/volatility-protection-workflow.js"
import { createConservativeOperatorControlHandlers } from "./create-operator-control-handlers.js"

export function createConservativeEngineProtectionContext({ context } = {}) {
  const { dependencies } = context
  const volatilityWorkflow = makeVolatilityProtectionWorkflow({
    state: context.state,
    isStopping: dependencies.isStopping,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
    getVolatilityData: dependencies.getVolatilityData,
    runTransition: context.runTransition,
    cancelOwnedBuyOrders: context.cancelOwnedBuyOrders,
    evaluateLatest: ({ symbol }) => context.evaluateLatestTransition({ symbol }),
    logger: createMarketComponentLogger({
      logger: dependencies.volatilityLogger ?? dependencies.logger,
      component: "market-volatility-protection",
    }),
  })
  Object.assign(context, volatilityWorkflow)
  Object.assign(context, createConservativeOperatorControlHandlers({
    state: context.state,
    pairs: context.pairs,
    runTransition: context.runTransition,
    volatilityProtectionEnabled: context.volatilityProtectionEnabled,
    hasPendingRecoveryManagedCancellation: context.hasPendingRecoveryManagedCancellation,
    cancelOwnedBuyOrders: context.cancelOwnedBuyOrders,
  }))
}
