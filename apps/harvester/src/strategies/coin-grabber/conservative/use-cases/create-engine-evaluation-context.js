import { normalizeStrategyId, StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { allocateOrderCommitments } from "../../../../domain/orders/allocate-order-commitments.js"
import { createFreshMarketPriceWaiter, createMarketPriceTransitionHandler } from "../../../../use-cases/create-market-price-transition-handler.js"
import { createShutdownRecoveryWorkflow } from "./create-shutdown-recovery-workflow.js"
import { createRecoverySellCancellationWorkflow } from "../../../../shared/application/create-recovery-sell-cancellation-workflow.js"
import { createOwnedOrderShutdownWorkflow } from "../../../../shared/application/create-owned-order-shutdown-workflow.js"
import { createTrailingBuyCancellationWorkflow } from "./create-trailing-buy-cancellation-workflow.js"
import { createConservativeTrailingBuyReplacementWorkflow } from "./create-trailing-buy-replacement-workflow.js"
import { matchesOwnedBuyExecutionIdentity } from "./create-owned-buy-cancellation-workflow.js"


function canReconcileUnknownOwnedSell({ context, strategyId, order } = {}) {
  if (typeof strategyId !== "string" || !order?.clientOrderId) {
    return false
  }
  const ownership = context.state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return typeof ownership?.strategyId === "string" &&
    normalizeStrategyId({ strategyId: ownership.strategyId }) ===
      normalizeStrategyId({ strategyId })
}

function createRecoverySellCancellationHandler({ context, dependencies } = {}) {
  const workflow = createRecoverySellCancellationWorkflow({
    getOwnedActiveOrders: ({ state, marketId, strategyId }) => {
      const expectedStrategyId = strategyId ?? StrategyId.COIN_GRABBER
      return state.registry.getActiveOrders({ marketId }).filter((order) => {
        const ownership = state.registry.getOwnership({
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId,
        })
        return typeof ownership?.strategyId === "string" &&
          normalizeStrategyId({ strategyId: ownership.strategyId }) ===
            normalizeStrategyId({ strategyId: expectedStrategyId })
      })
    },
    allowUnknownOrderReconciliation: dependencies.allowUnknownOrderReconciliation ??
      ((options = {}) => canReconcileUnknownOwnedSell({
        context,
        ...options,
      })),
    validateCancellationScope: dependencies.validateRecoverySellCancellationScope,
  })
  return (options = {}) => workflow({
    context: {
      state: context.state,
      broker: dependencies.broker,
      logger: dependencies.logger,
      ensureCancellationEligible: context.ensureCancellationEligible,
      publishDurableIntent: context.publishDurableIntent,
      cancelOrderWithOperationalState: context.cancelOrderWithOperationalState,
      markCancellationUnknown: context.markCancellationUnknown,
      markCancellationFailure: context.markCancellationFailure,
      publishOrderCancelFailed: context.publishOrderCancelFailed,
      publishOrderCancelled: context.publishOrderCancelled,
      reconcileTerminalOrderFills: context.reconcileTerminalOrderFills,
      reconcileOwnedOrderFills: (reconcileOptions = {}) => context.reconcileOwnedOrderFills?.(reconcileOptions),
      assertReconciledSellExecution: context.assertReconciledSellExecution,
      completeRecoveryCycle: dependencies.completeRecoveryCycle,
      publishRecoveryCycleNotCompleted: context.publishRecoveryCycleNotCompleted,
      pause: context.pause,
      pairs: context.pairs,
      eventPublisher: dependencies.eventPublisher,
    },
    ...options,
  })
}

function createConservativeEngineRecoverySubmissionContext({ context } = {}) {
  const { dependencies } = context
  context.cancelAndReconcileRecoverySells = createRecoverySellCancellationHandler({
    context,
    dependencies,
  })
  const trailingBuyCancellation = createTrailingBuyCancellationWorkflow({
    matchesOwnedBuyExecutionIdentity,
  })
  context.cancelAndReconcileTrailingBuy = (options = {}) => trailingBuyCancellation({
    context: {
      ensureCancellationEligible: context.ensureCancellationEligible,
      publishDurableIntent: context.publishDurableIntent,
      cancelOrderWithOperationalState: context.cancelOrderWithOperationalState,
      markCancellationUnknown: context.markCancellationUnknown,
      markCancellationFailure: context.markCancellationFailure,
      publishOrderCancelFailed: context.publishOrderCancelFailed,
      publishOrderCancelled: context.publishOrderCancelled,
      state: context.state,
      broker: dependencies.broker,
      updateTradingAccounting: dependencies.updateTradingAccounting,
      pause: context.pause,
    },
    ...options,
  })
  context.maybeReplaceTrailingBuy = createConservativeTrailingBuyReplacementWorkflow({
    context,
    dependencies,
  })
}

function createEngineLegacyPositionReducerActionAuthorizer({ context, dependencies } = {}) {
  const legacyPositionReducerPairs = dependencies.legacyPositionReducerPairs ?? dependencies.recoverySellerPairs
  if (Object.keys(legacyPositionReducerPairs ?? {}).length === 0) {
    return undefined
  }
  const createAuthorizer = dependencies.createLegacyPositionReducerActionAuthorizer
  if (typeof createAuthorizer !== "function") {
    throw new TypeError("Shared bootstrap must inject the public Legacy Position Reducer action-authorizer factory")
  }
  return createAuthorizer({
    state: context.state,
    legacyPositionReducerPairs,
    legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow ?? dependencies.recoverySellerStopWorkflow,
    getPortfolio: dependencies.getPortfolio,
    getAccountSnapshot: dependencies.getAccountSnapshot,
    getAdditionalTrackedBaseQuantity: dependencies.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: dependencies.getAdditionalTrackedQuoteCashFlow,
    allocateOrderCommitments,
  })
}
function createLatestTransitionEvaluatorDependencies({
  context,
  dependencies,
  authorizeLegacyPositionReducerAction,
} = {}) {
  const actionAuthorizer = authorizeLegacyPositionReducerAction
  return {
    strategyId: StrategyId.COIN_GRABBER,
    state: context.state,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    isStopping: dependencies.isStopping,
    canTrade: dependencies.canTrade,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    getVolatilityData: dependencies.getVolatilityData,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
    nextEvaluationId: context.nextEvaluationId,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    pairs: context.pairs,
    settings: context.settings,
    logger: dependencies.logger,
    legacyPositionReducerLogger: dependencies.legacyPositionReducerLogger,
    strategyPolicy: dependencies.strategyPolicy,
    evaluateLegacyPositionReducerTransition: dependencies.evaluateLegacyPositionReducerTransition,
    authorizeLegacyPositionReducerAction: actionAuthorizer,
    legacyPositionReducerPairs: dependencies.legacyPositionReducerPairs,
    aggressivePairs: dependencies.aggressivePairs ?? {},
    getAggressiveGridState: dependencies.getAggressiveGridState,
    transitionAggressiveGridState: dependencies.transitionAggressiveGridState,
    getAggressiveInventoryBasisLedger: dependencies.getAggressiveInventoryBasisLedger,
    isAggressiveMarketStopped: ({ marketId } = {}) =>
      context.aggressiveStoppedMarkets.has(marketId),
    evaluateAggressiveStrategy: dependencies.evaluateAggressiveStrategy,
    legacyPositionReducerWorkflow: dependencies.legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow,
    submitLegacyPositionReducerOrder: context.submitLegacyPositionReducerOrder,
    getLegacyPositionReducerMarketMetadata: dependencies.getLegacyPositionReducerMarketMetadata,
    pause: context.pause,
    completeRecoveryCycle: dependencies.completeRecoveryCycle,
    eventPublisher: dependencies.eventPublisher,
    publishRecoveryCycleNotCompleted: context.publishRecoveryCycleNotCompleted,
    getAccountSnapshot: dependencies.getAccountSnapshot,
    getAdditionalTrackedBaseQuantity: dependencies.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: dependencies.getAdditionalTrackedQuoteCashFlow,
    allocateOrderCommitments,
    submit: context.submit,
    setShutdownRecoverySubmissionAllowed: (value) => { context.shutdownRecoverySubmission.allowed = value },
    evaluateLatestTransition: (options) => context.evaluateLatestTransition(options),
  }
}

function createConservativeEngineEvaluationContext({ context } = {}) {
  const { dependencies } = context
  const authorizeLegacyPositionReducerAction = createEngineLegacyPositionReducerActionAuthorizer({
    context,
    dependencies,
  })
  const createLatestTransitionEvaluator = context.dependencies?.createLatestTransitionEvaluator
  if (typeof createLatestTransitionEvaluator !== "function") {
    throw new Error("Shared bootstrap must inject the public strategy transition evaluator")
  }
  context.evaluateLatestTransition = createLatestTransitionEvaluator(
    createLatestTransitionEvaluatorDependencies({
      context,
      dependencies,
      authorizeLegacyPositionReducerAction,
    }),
  )
  const workflow = createShutdownRecoveryWorkflow({
    state: context.state,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    pairs: context.pairs,
    strategyPolicy: dependencies.strategyPolicy,
    settings: context.settings,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    cancelAndReconcileRecoverySells: context.cancelAndReconcileRecoverySells,
    reconcileOwnedOrders: (options = {}) => context.reconcileOwnedOrders(options),
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    evaluateLatestTransition: context.evaluateLatestTransition,
    isStopping: dependencies.isStopping,
    runTransition: context.runTransition,
  })
  context.reconcileRecoverySellsForShutdown = workflow.reconcileRecoverySellsForShutdown
  context.auditShutdownRecoverySellCoverage = workflow.auditShutdownRecoverySellCoverage
  const ownedOrderShutdownWorkflow = createOwnedOrderShutdownWorkflow({
    state: context.state,
    pairs: context.pairs,
    isStopping: dependencies.isStopping,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    cancelAndReconcileRecoverySells: context.cancelAndReconcileRecoverySells,
    cancelOwnedBuyOrdersForShutdown: (options = {}) => context.cancelOwnedBuyOrdersForShutdown(options),
    reconcileOwnedOrders: (options = {}) => context.reconcileOwnedOrders(options),
    runTransition: context.runTransition,
  })
  context.cancelOwnedBuysForShutdown = ownedOrderShutdownWorkflow.cancelOwnedBuysForShutdown
  context.reconcileOwnedOrdersForShutdown = ownedOrderShutdownWorkflow.reconcileOwnedOrdersForShutdown
  context.cancelOwnedSellsForShutdown = ownedOrderShutdownWorkflow.cancelOwnedSellsForShutdown
  context.auditOwnedSellTerminality = ownedOrderShutdownWorkflow.auditOwnedSellTerminality
}

function createConservativeEngineMarketEventContext({ context, createMarketBookTransitionHandler } = {}) {
  const { dependencies } = context
  const freshMarketPriceWaiter = createFreshMarketPriceWaiter({
    state: context.state,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    setTimeoutFn: dependencies.setTimeoutFn,
    clearTimeoutFn: dependencies.clearTimeoutFn,
  })
  context.waitForFreshMarketPrice = freshMarketPriceWaiter.waitForFreshMarketPrice
  context.processMarketBookTransition = createMarketBookTransitionHandler({
    state: context.state,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    evaluateLatestTransition: context.evaluateLatestTransition,
  })
  context.processMarketPriceTransition = createMarketPriceTransitionHandler({
    state: context.state,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    logger: dependencies.logger,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    canTrade: dependencies.canTrade,
    maybeReplaceTrailingBuy: context.maybeReplaceTrailingBuy,
    evaluateLatestTransition: context.evaluateLatestTransition,
    nextMarketPriceEventId: context.nextMarketPriceEventId,
    notifyFreshMarketPrice: freshMarketPriceWaiter.notifyFreshMarketPrice,
  })
}

export {
  createConservativeEngineEvaluationContext,
  createConservativeEngineMarketEventContext,
  createConservativeEngineRecoverySubmissionContext,
  createEngineLegacyPositionReducerActionAuthorizer,
  createLatestTransitionEvaluatorDependencies,
}
// Compatibility export for older engine composition tests and integrations.
export function createEngineRecoverySellerActionAuthorizer({ context, dependencies = {} } = {}) {
  return createEngineLegacyPositionReducerActionAuthorizer({
    context,
    dependencies: {
      ...dependencies,
      legacyPositionReducerPairs:
        dependencies.legacyPositionReducerPairs ?? dependencies.recoverySellerPairs,
      legacyPositionReducerStopWorkflow:
        dependencies.legacyPositionReducerStopWorkflow ?? dependencies.recoverySellerStopWorkflow,
    },
  })
}
