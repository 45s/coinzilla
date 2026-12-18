import { toResult } from "@coinzilla/utils"
import { makeOrderEventWorkflow } from "../../use-cases/order-event-workflow.js"
import { createHarvesterOrderEventAdapters } from "./create-harvester-order-event-adapters.js"

function createLegacyPositionReducerStopLatch({ dependencies } = {}) {
  return ({ order, reason, error } = {}) => {
    if (typeof dependencies.latchLegacyPositionReducerSubmissionFailure !== "function") {
      return toResult({ error: new Error("Missing public Legacy Position Reducer STOP latch capability") })
    }
    return dependencies.latchLegacyPositionReducerSubmissionFailure({
      legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow,
      order,
      reason,
      error,
    })
  }
}

export function createHarvesterOrderEventContext({ context, createOwnedOrderManagementHandlers } = {}) {
  const { dependencies } = context
  const latchLegacyPositionReducerStop = createLegacyPositionReducerStopLatch({ dependencies })
  const strategyAdapters = createHarvesterOrderEventAdapters({
    state: context.state,
    dependencies,
    recordBuyExecutionFill: context.recordBuyExecutionFill,
    recordSellExecutionFill: context.recordSellExecutionFill,
    latchLegacyPositionReducerStop,
    pause: context.pause,
  })
  const orderEventWorkflow = makeOrderEventWorkflow({
    state: context.state,
    broker: dependencies.broker,
    eventPublisher: dependencies.eventPublisher,
    logger: dependencies.logger,
    debugLprSellOrder: dependencies.debugLprSellOrder === true,
    pairs: context.pairs,
    strategyOrderEventAdapters: strategyAdapters.byStrategyId,
    defaultOrderEventAdapter: strategyAdapters.defaultOrderEventAdapter,
    handleStrategyOrderStatus: dependencies.handleStrategyOrderStatus,
    recordBuyExecutionFill: context.recordBuyExecutionFill,
    recordSellExecutionFill: context.recordSellExecutionFill,
    pause: context.pause,
    resolveRecoveryManagedCancellation: context.resolveRecoveryManagedCancellation,
    cancelAndReconcileRecoverySells: context.cancelAndReconcileRecoverySells,
    refreshAccountSnapshot: dependencies.refreshAccountSnapshot,
    getStrategySellPlan: dependencies.getLegacyPositionReducerSellPlan,
    reconcileMixedSell: dependencies.legacyPositionReducerWorkflow?.reconcileTerminalMixedSellFromCanonicalOrder,
    latchStrategyStop: latchLegacyPositionReducerStop,
    evaluateLatestTransition: context.evaluateLatestTransition,
    getReconciledBuyExecutionPrice: context.getReconciledBuyExecutionPrice,
    assertReconciledSellExecution: context.assertReconciledSellExecution,
    completeRecoveryCycle: dependencies.completeRecoveryCycle,
    publishRecoveryCycleNotCompleted: context.publishRecoveryCycleNotCompleted,
    isStopping: dependencies.isStopping,
    onUnownedExternalOrderObserved: dependencies.onUnownedExternalOrderObserved,
    isCurrentProcessClientOrderId: context.submit?.isCurrentProcessClientOrderId,
    latchLegacyPositionReducerStop,
  })
  Object.assign(context, orderEventWorkflow)
  const ownedOrderManagement = createOwnedOrderManagementHandlers({
    state: context.state,
    broker: dependencies.broker,
    processExecutionFillTransition: context.processExecutionFillTransition,
    processUserDataEventTransition: context.processUserDataEventTransition,
    pause: context.pause,
    ensureCancellationEligible: context.ensureCancellationEligible,
    publishDurableIntent: context.publishDurableIntent,
    cancelOrderWithOperationalState: context.cancelOrderWithOperationalState,
    markCancellationUnknown: context.markCancellationUnknown,
    markCancellationFailure: context.markCancellationFailure,
    publishOrderCancelled: context.publishOrderCancelled,
    publishOrderCancelFailed: context.publishOrderCancelFailed,
    runTransition: context.runTransition,
  })
  Object.assign(context, ownedOrderManagement)
}
