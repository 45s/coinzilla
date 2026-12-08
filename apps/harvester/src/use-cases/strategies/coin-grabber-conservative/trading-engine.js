import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import { createStrategyLogger } from "../../../application/logging/create-strategy-logger.js"
import {
  createConservativeEngineBaseContext,
  createConservativeEngineCancellationContext,
  createConservativeEnginePublishingContext,
  createConservativeEngineSubmissionContext,
} from "./create-conservative-engine-runtime-context.js"
import { createConservativeEnginePublicApi } from "./create-conservative-engine-public-api.js"
import { createConservativeEngineRuntimeOperations } from "./create-conservative-engine-runtime-operations.js"
import {
  createConservativeEngineEvaluationContext,
  createConservativeEngineMarketEventContext,
  createConservativeEngineRecoverySubmissionContext,
} from "./create-conservative-engine-evaluation-context.js"
import {
  createConservativeEngineOrderEventContext,
  createConservativeEngineProtectionContext,
  latchRecoverySellerSubmissionFailure,
} from "./create-conservative-engine-order-event-context.js"
import { createOwnedOrderManagementHandlers } from "./create-conservative-owned-order-management.js"
import {
  createMarketBookTransitionHandler,
  isPostOnlyOrderCrossing,
} from "./create-conservative-market-book.js"
export { createMarketBook, isPostOnlyOrderCrossing } from "./create-conservative-market-book.js"
import { validateConservativeTradingEngineOptions } from "./validate-conservative-trading-engine-options.js"

export { createConservativeEngineOrderEventContext }

function createConservativeTradingEngineDependencies({ options = {} } = {}) {
  const {
    getAdditionalTrackedBaseQuantity = () => [],
    getAdditionalTrackedQuoteCashFlow = () => [],
    hasUnownedOpenOrdersForSymbol = () => false,
    isMarketBookFresh = () => false,
    now = Date.now,
    logger,
    volatilityLogger = logger,
    initialState = {},
  } = options

  return {
    ...options,
    getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow,
    hasUnownedOpenOrdersForSymbol,
    isMarketBookFresh,
    now,
    volatilityLogger,
    logger: logger
      ? createStrategyLogger({
        logger,
        strategyId: StrategyId.COIN_GRABBER,
      })
      : logger,
    recoverySellerLogger: logger
      ? createStrategyLogger({
        logger,
        strategyId: StrategyId.RECOVERY_SELLER,
      })
      : logger,
    initialState,
  }
}

export function makeConservativeTradingEngine(options = {}) {
  const dependencies = createConservativeTradingEngineDependencies({ options })
  validateConservativeTradingEngineOptions(dependencies)
  const context = createConservativeEngineBaseContext({ dependencies })
  createConservativeEnginePublishingContext({ context })
  createConservativeEngineCancellationContext({ context })
  createConservativeEngineSubmissionContext({
    context,
    isPostOnlyOrderCrossing,
    latchRecoverySellerSubmissionFailure,
  })
  createConservativeEngineRecoverySubmissionContext({ context })
  createConservativeEngineEvaluationContext({ context })
  createConservativeEngineMarketEventContext({
    context,
    createMarketBookTransitionHandler,
  })
  createConservativeEngineOrderEventContext({
    context,
    createOwnedOrderManagementHandlers,
  })
  createConservativeEngineProtectionContext({ context })
  createConservativeEngineRuntimeOperations({ context })
  return createConservativeEnginePublicApi({ context })
}
