import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import { createMarketVolatilityProtectionEligibility } from "../../../domain/market/create-market-volatility-protection-eligibility.js"
import { createMarketComponentLogger } from "../../../application/logging/create-market-component-logger.js"
import { createStrategyLogger } from "../../../application/logging/create-strategy-logger.js"
import { assertDecimalString, compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { isCanonicalNonNegativeSafeInteger } from "../../../domain/time/is-canonical-non-negative-safe-integer.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../../domain/external-orders-policy.js"
import { makeExecuteStrategyDecision } from "../../execute-strategy-decision.js"
import { createRecoverySellerOrderSubmitter } from "../../create-recovery-seller-order-submitter.js"
import { createRecoverySellerActionAuthorizer } from "../../create-recovery-seller-action-authorizer.js"
import { makeCollectOwnedOrderSnapshots } from "../../collect-owned-order-snapshots.js"
import { applyOwnedOrderSnapshots, reconcileOwnedOrdersTransition } from "../../reconcile-owned-orders.js"
import { makeOrderEventWorkflow } from "../../order-event-workflow.js"
import { makeVolatilityProtectionWorkflow } from "../../volatility-protection-workflow.js"
import { createSubmissionGate } from "../../create-submission-gate.js"
import { createPauseHandler, getConservativeOwnedActiveOrders } from "./create-strategy-safety-pause-workflow.js"
import { createRecoverySellCancellationWorkflow } from "./create-recovery-sell-cancellation-workflow.js"
import { createTrailingBuyCancellationWorkflow } from "./create-trailing-buy-cancellation-workflow.js"
import { createAcknowledgedFillReconciliationWorkflow } from "./create-acknowledged-fill-reconciliation-workflow.js"
import { createConservativeOperatorMarketSnapshotsGetter } from "./create-conservative-operator-market-snapshots.js"
import { createConservativeOperatorControlHandlers } from "./create-conservative-operator-control-handlers.js"
import { createConservativeOrderSubmissionLifecycle } from "./create-conservative-order-submission-lifecycle.js"
import { createConservativeEngineBaseContext, createConservativeEngineCancellationContext, createConservativeEnginePublishingContext, createConservativeEngineSubmissionContext } from "./create-conservative-engine-runtime-context.js"
import { createConservativeEnginePublicApi } from "./create-conservative-engine-public-api.js"
import { createConservativeEngineRuntimeOperations } from "./create-conservative-engine-runtime-operations.js"
import { createConservativeEngineEvaluationContext, createConservativeEngineMarketEventContext, createConservativeEngineRecoverySubmissionContext } from "./create-conservative-engine-evaluation-context.js"
import { createConservativeEngineOrderEventContext, createConservativeEngineProtectionContext, latchRecoverySellerSubmissionFailure } from "./create-conservative-engine-order-event-context.js"
import { createOwnedOrderManagementHandlers } from "./create-conservative-owned-order-management.js"
import { createMarketBook, createMarketBookTransitionHandler, isPostOnlyOrderCrossing } from "./create-conservative-market-book.js"
export { createMarketBook, isPostOnlyOrderCrossing } from "./create-conservative-market-book.js"
import { createMarketEventOperations } from "./create-conservative-market-event-operations.js"
import { createDurableIntentPublisher, createRecoveryCycleNotCompletedPublisher } from "./create-conservative-durable-lifecycle-publishers.js"
import { createCancellationFailureHandlers, createOrderCancellationEventPublishers } from "./create-conservative-cancellation-event-handlers.js"
import { createConservativeEngineState, createRecoveryManagedCancellationState } from "./create-conservative-engine-state.js"
import { createConservativeExecutionFillAccounting } from "./create-conservative-execution-fill-accounting.js"
import { createConservativeOrderCancellationCommand, createConservativeOwnedBuyCancellationWorkflow, matchesOwnedBuyExecutionIdentity } from "./create-conservative-owned-buy-cancellation-workflow.js"
import { createConservativeTrailingBuyReplacementWorkflow } from "./create-conservative-trailing-buy-replacement-workflow.js"
import { createShutdownRecoveryWorkflow } from "./create-shutdown-recovery-workflow.js"
import { createConservativeShutdownSafety } from "./create-conservative-shutdown-safety.js"
import { createAggressiveStopWorkflow } from "../../create-aggressive-stop-workflow.js"
import { createLatestTransitionEvaluator } from "../../create-latest-transition-evaluator.js"
import { createMarketMetadataCache } from "../../create-market-metadata-cache.js"
import { createFreshMarketPriceWaiter, createMarketPriceTransitionHandler } from "../../create-market-price-transition-handler.js"
import { validateConservativeTradingEngineOptions } from "./validate-conservative-trading-engine-options.js"
import { HARVESTER_EVENT_NAMES } from "../../../application/events/event-names.js"
import {
  mapStrategyPausedData,
} from "../../../application/events/lifecycle-event-dtos.js"
import { validateCancellationEligibility } from "../../../domain/orders/validate-cancellation-eligibility.js"
import { allocateOrderCommitments } from "../../../domain/orders/allocate-order-commitments.js"
import { validateMarketTradingReadiness } from "../../../domain/market/validate-market-trading-readiness.js"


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
  createConservativeEngineSubmissionContext({ context, isPostOnlyOrderCrossing, latchRecoverySellerSubmissionFailure })
  createConservativeEngineRecoverySubmissionContext({ context })
  createConservativeEngineEvaluationContext({ context })
  createConservativeEngineMarketEventContext({ context, createMarketBookTransitionHandler })
  createConservativeEngineOrderEventContext({ context, createOwnedOrderManagementHandlers })
  createConservativeEngineProtectionContext({ context })
  createConservativeEngineRuntimeOperations({ context })
  return createConservativeEnginePublicApi({ context })
}
