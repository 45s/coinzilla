import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import { createStrategyLogger } from "../../../application/logging/create-strategy-logger.js"
import {
  createConservativeEngineBaseContext,
  createConservativeEngineCancellationContext,
  createConservativeEnginePublishingContext,
  createConservativeEngineSubmissionContext,
} from "./create-engine-runtime-context.js"
import { createConservativeEnginePublicApi } from "./create-engine-public-api.js"
import { createConservativeEngineRuntimeOperations } from "./create-engine-runtime-operations.js"
import {
  createConservativeEngineEvaluationContext,
  createConservativeEngineMarketEventContext,
  createConservativeEngineRecoverySubmissionContext,
} from "./create-engine-evaluation-context.js"
import {
  createConservativeEngineOrderEventContext,
  createConservativeEngineProtectionContext,
  latchLegacyPositionReducerSubmissionFailure,
} from "./create-engine-order-event-context.js"
import { createOwnedOrderManagementHandlers } from "./create-owned-order-management.js"
import {
  createMarketBookTransitionHandler,
  isPostOnlyOrderCrossing,
} from "./create-market-book.js"
export { createMarketBook, isPostOnlyOrderCrossing } from "./create-market-book.js"
import { validateConservativeTradingEngineOptions } from "./validate-trading-engine-options.js"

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
    legacyPositionReducerLogger: logger
      ? createStrategyLogger({
        logger,
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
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
    latchLegacyPositionReducerSubmissionFailure,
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
