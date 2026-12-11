import { StrategyId, isLegacyPositionReducerStrategyId } from "../domain/strategy-ids.js"
import { createStrategyLogger } from "../../application/logging/create-strategy-logger.js"
import {
  createConservativeEngineBaseContext,
  createConservativeEngineCancellationContext,
  createConservativeEnginePublishingContext,
  createConservativeEngineSubmissionContext,
  createConservativeEnginePublicApi,
  createConservativeEngineRuntimeOperations,
  createConservativeEngineEvaluationContext,
  createConservativeEngineMarketEventContext,
  createConservativeEngineRecoverySubmissionContext,
  createConservativeEngineProtectionContext,
  createOwnedOrderManagementHandlers,
  createMarketBookTransitionHandler,
  isPostOnlyOrderCrossing,
  validateConservativeTradingEngineOptions,
} from "../../strategies/coin-grabber/conservative/index.js"
import {
  latchLegacyPositionReducerSubmissionFailure,
  resolveLegacyPositionReducerTransitionEvaluator,
  validateLegacyPositionReducerRecoverySellCancellationScope,
  canReconcileLegacyPositionReducerUnknownSell,
  handleLegacyPositionReducerOrderStatus,
  createLegacyPositionReducerSubmissionPolicy,
} from "../../strategies/legacy-position-reducer/index.js"
import { createHarvesterOrderEventContext } from "./create-harvester-order-event-context.js"

function createHarvesterTradingEngineDependencies({ options = {} } = {}) {
  const {
    evaluateRecoverySellerTransition: historicalEvaluateRecoverySellerTransition,
    ...canonicalOptions
  } = options
  const {
    getAdditionalTrackedBaseQuantity = () => [],
    getAdditionalTrackedQuoteCashFlow = () => [],
    hasUnownedOpenOrdersForSymbol = () => false,
    isMarketBookFresh = () => false,
    now = Date.now,
    logger,
    volatilityLogger = logger,
    initialState = {},
  } = canonicalOptions
  const evaluateLegacyPositionReducerTransition = resolveLegacyPositionReducerTransitionEvaluator({
    canonical: canonicalOptions.evaluateLegacyPositionReducerTransition,
    historical: historicalEvaluateRecoverySellerTransition,
  })

  return {
    ...canonicalOptions,
    evaluateLegacyPositionReducerTransition,
    latchLegacyPositionReducerSubmissionFailure,
    allowUnknownOrderReconciliation: canReconcileLegacyPositionReducerUnknownSell,
    handleStrategyOrderStatus: handleLegacyPositionReducerOrderStatus,
    legacyPositionReducerSubmissionPolicy: createLegacyPositionReducerSubmissionPolicy(),
    validateRecoverySellCancellationScope: ({ context, symbol, strategyId, positionId, cycleId }) =>
      isLegacyPositionReducerStrategyId(strategyId)
        ? validateLegacyPositionReducerRecoverySellCancellationScope({
          context,
          symbol,
          strategyId,
          positionId,
          cycleId,
        })
        : undefined,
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

/**
 * Compose the account-wide Harvester runtime from strategy public entry points.
 * Strategy implementation details remain behind their bounded-context indexes.
 */
export function createHarvesterTradingEngine(options = {}) {
  const dependencies = createHarvesterTradingEngineDependencies({ options })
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
  createHarvesterOrderEventContext({
    context,
    createOwnedOrderManagementHandlers,
  })
  createConservativeEngineProtectionContext({ context })
  createConservativeEngineRuntimeOperations({ context })
  return createConservativeEnginePublicApi({ context })
}
