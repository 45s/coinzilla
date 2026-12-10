import { toResult } from "@coinzilla/utils"
import { createMarketComponentLogger } from "../../../application/logging/create-market-component-logger.js"
import { makeOrderEventWorkflow } from "../../order-event-workflow.js"
import { makeVolatilityProtectionWorkflow } from "../../volatility-protection-workflow.js"
import { createConservativeOperatorControlHandlers } from "./create-operator-control-handlers.js"

async function latchRecoverySellerSubmissionFailure({
  recoverySellerStopWorkflow,
  order,
  reason,
  outcome,
  error,
} = {}) {
  if (typeof recoverySellerStopWorkflow?.latch !== "function") {
    return toResult({
      error: new Error("Recovery Seller submission failure requires the durable global STOP workflow"),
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
  return recoverySellerStopWorkflow.latch({
    explanation: `Recovery Seller submission requires operator reconciliation (${reason ?? outcome ?? "UNRESOLVED"}): ${detail}`,
    ...(orderIdentity === undefined ? {} : { orderIdentity }),
  })
}

async function latchLegacyPositionReducerOrderSafetyStop({
  legacyPositionReducerStopWorkflow,
  order,
  reason,
  error,
} = {}) {
  if (typeof legacyPositionReducerStopWorkflow?.latch !== "function") {
    return toResult({
      error: new Error("Legacy Position Reducer order safety STOP requires the durable global STOP workflow"),
    })
  }
  return legacyPositionReducerStopWorkflow.latch({
    explanation: `Legacy Position Reducer safety STOP (${reason}): ${error?.message ?? String(error)}`,
    orderIdentity: {
      clientOrderId: order.clientOrderId,
      ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
        ? { brokerOrderId: order.brokerOrderId }
        : {}),
    },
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
    reconcileAggressiveGridBuyOrderTerminal: dependencies.reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal: dependencies.reconcileAggressiveGridSellOrderTerminal,
    updateLegacyPositionReducerAccounting: dependencies.updateLegacyPositionReducerAccounting ?? dependencies.updateRecoverySellerAccounting,
    recordBuyExecutionFill: context.recordBuyExecutionFill,
    recordSellExecutionFill: context.recordSellExecutionFill,
    pause: context.pause,
    resolveRecoveryManagedCancellation: context.resolveRecoveryManagedCancellation,
    cancelAndReconcileRecoverySells: context.cancelAndReconcileRecoverySells,
    refreshAccountSnapshot: dependencies.refreshAccountSnapshot,
    getLegacyPositionReducerSellPlan: dependencies.getLegacyPositionReducerSellPlan ?? dependencies.getRecoverySellerSellPlan,
    evaluateLatestTransition: context.evaluateLatestTransition,
    getReconciledBuyExecutionPrice: context.getReconciledBuyExecutionPrice,
    assertReconciledSellExecution: context.assertReconciledSellExecution,
    completeRecoveryCycle: dependencies.completeRecoveryCycle,
    publishRecoveryCycleNotCompleted: context.publishRecoveryCycleNotCompleted,
    isStopping: dependencies.isStopping,
    onUnownedExternalOrderObserved: dependencies.onUnownedExternalOrderObserved,
    isCurrentProcessClientOrderId: context.submit?.isCurrentProcessClientOrderId,
    reconcileLegacyPositionReducerMixedSell: dependencies.legacyPositionReducerWorkflow?.reconcileTerminalMixedSellFromCanonicalOrder ?? dependencies.recoverySellerWorkflow?.reconcileTerminalMixedSellFromCanonicalOrder,
    latchLegacyPositionReducerStop: ({ order, reason, error } = {}) =>
      latchLegacyPositionReducerOrderSafetyStop({
        legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow ?? dependencies.recoverySellerStopWorkflow,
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

export { latchRecoverySellerSubmissionFailure }