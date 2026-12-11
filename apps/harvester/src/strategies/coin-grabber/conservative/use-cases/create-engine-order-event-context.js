import { toResult } from "@coinzilla/utils"
import { createMarketComponentLogger } from "../../../../application/logging/create-market-component-logger.js"
import { makeOrderEventWorkflow } from "../../../../use-cases/order-event-workflow.js"
import { makeVolatilityProtectionWorkflow } from "../../../../use-cases/volatility-protection-workflow.js"
import { createConservativeOperatorControlHandlers } from "./create-operator-control-handlers.js"

export async function latchLegacyPositionReducerSubmissionFailure({
  legacyPositionReducerStopWorkflow,
  order,
  reason,
  outcome,
  error,
} = {}) {
  if (typeof legacyPositionReducerStopWorkflow?.latch !== "function") {
    return toResult({
      error: new Error("Legacy Position Reducer submission failure requires the durable global STOP workflow"),
    })
  }
  let detail = "no additional error details"
  if (error instanceof Error) {
    detail = error.message
  } else if (error !== undefined) {
    detail = String(error)
  }
  const orderIdentity = typeof order?.clientOrderId === "string" && order.clientOrderId.trim()
    ? {
        clientOrderId: order.clientOrderId,
        ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
          ? { brokerOrderId: order.brokerOrderId }
          : {}),
      }
    : undefined
  return legacyPositionReducerStopWorkflow.latch({
    explanation: `Legacy Position Reducer submission requires operator reconciliation (${reason ?? outcome ?? "UNRESOLVED"}): ${detail}`,
    ...(orderIdentity === undefined ? {} : { orderIdentity }),
  })
}

// Explicit compatibility boundary for historical Recovery Seller callers.
// Explicit compatibility boundary for historical Recovery Seller submission callers.
export function latchRecoverySellerSubmissionFailure({
  recoverySellerStopWorkflow,
  legacyPositionReducerStopWorkflow,
  ...input
} = {}) {
  return latchLegacyPositionReducerSubmissionFailure({
    ...input,
    legacyPositionReducerStopWorkflow:
      legacyPositionReducerStopWorkflow ?? recoverySellerStopWorkflow,
  })
}

export function createConservativeEngineOrderEventContext({ context, createOwnedOrderManagementHandlers } = {}) {
  const { dependencies } = context
  const orderEventWorkflow = makeOrderEventWorkflow({
    state: context.state,
    broker: dependencies.broker,
    eventPublisher: dependencies.eventPublisher,
    logger: dependencies.logger,
    pairs: context.pairs,
    updateTradingAccounting: dependencies.updateTradingAccounting,
    updateAggressiveTradingAccounting: dependencies.updateAggressiveTradingAccounting,
    resolveAggressiveSellFillAllocations: dependencies.resolveAggressiveSellFillAllocations,
    reconcileAggressiveGridBuyOrderTerminal: dependencies.reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal: dependencies.reconcileAggressiveGridSellOrderTerminal,
    updateLegacyPositionReducerAccounting: dependencies.updateLegacyPositionReducerAccounting,
    recordBuyExecutionFill: context.recordBuyExecutionFill,
    recordSellExecutionFill: context.recordSellExecutionFill,
    pause: context.pause,
    resolveRecoveryManagedCancellation: context.resolveRecoveryManagedCancellation,
    cancelAndReconcileRecoverySells: context.cancelAndReconcileRecoverySells,
    refreshAccountSnapshot: dependencies.refreshAccountSnapshot,
    getLegacyPositionReducerSellPlan: dependencies.getLegacyPositionReducerSellPlan,
    evaluateLatestTransition: context.evaluateLatestTransition,
    getReconciledBuyExecutionPrice: context.getReconciledBuyExecutionPrice,
    assertReconciledSellExecution: context.assertReconciledSellExecution,
    completeRecoveryCycle: dependencies.completeRecoveryCycle,
    publishRecoveryCycleNotCompleted: context.publishRecoveryCycleNotCompleted,
    isStopping: dependencies.isStopping,
    onUnownedExternalOrderObserved: dependencies.onUnownedExternalOrderObserved,
    isCurrentProcessClientOrderId: context.submit?.isCurrentProcessClientOrderId,
    reconcileLegacyPositionReducerMixedSell: dependencies.legacyPositionReducerWorkflow?.reconcileTerminalMixedSellFromCanonicalOrder,
    latchLegacyPositionReducerStop: ({ order, reason, error } = {}) =>
      latchLegacyPositionReducerSubmissionFailure({
        legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow,
        order,
        reason,
        error,
      }),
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
