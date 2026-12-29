import { CanonicalOrder } from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"
import {
  attachOrderProviderIdentity,
  createProcessExecutionFillTransition,
} from "./execution-fill-workflow.js"
import { makeReconcileTerminalOrderFills } from "./reconcile-terminal-order-fills.js"
import { createUserDataEventTransition } from "./create-user-data-event-transition.js"


function resolveRegisteredOrder({
      state,
      order,
    }) {
  if (!(order instanceof CanonicalOrder)) {
    return order
  }
  const byBrokerOrderId = order.brokerOrderId === undefined
    ? undefined
    : state.registry?.getOrderByBrokerOrderId?.({
      brokerOrderId: order.brokerOrderId,
      marketId: order.market.id,
    })
  const byClientOrderId = order.clientOrderId === undefined
    ? undefined
    : state.registry?.getOrder?.({
      clientOrderId: order.clientOrderId,
    })
  if (byBrokerOrderId && byClientOrderId &&
      byBrokerOrderId.clientOrderId !== byClientOrderId.clientOrderId) {
    throw new Error("Order event brokerOrderId and clientOrderId identify different registered orders")
  }
  return byBrokerOrderId ?? byClientOrderId ?? order
}

function createBrokerOrderCacheKey({ marketId, brokerOrderId }) {
  return `${marketId}:${brokerOrderId}`
}

function findRegisteredOrderByBrokerId({ state, brokerOrderId, symbol }) {
  const matches = state.registry?.orders?.filter((order) =>
    order.brokerOrderId === brokerOrderId &&
    order.market.symbol === symbol,
  ) ?? []
  if (matches.length > 1) {
    throw new Error("Broker order identity is ambiguous within the requested market")
  }
  return matches[0]
}

function createProviderAttributedFillHistoryBroker({ broker, state, ordersByBrokerId }) {
  return {
    ...broker,
    getFills: async ({ symbol, orderId }) => {
      const result = await broker.getFills({
        symbol,
        orderId,
      })
      if (result?.ok !== true || !Array.isArray(result.data)) {
        return result
      }
      const registeredOrder = findRegisteredOrderByBrokerId({
        state,
        brokerOrderId: orderId,
        symbol,
      })
      const order = registeredOrder
        ? ordersByBrokerId.get(createBrokerOrderCacheKey({
            marketId: registeredOrder.market.id,
            brokerOrderId: registeredOrder.brokerOrderId,
          })) ?? registeredOrder
        : undefined
      if (!order) {
        return result
      }
      return {
        ...result,
        data: result.data.map((fill) => attachOrderProviderIdentity({
          order,
          fill,
        })),
      }
    },
  }
}

function resolveStrategyOrderEventAdapter({ dependencies, ownership } = {}) {
  if (!ownership?.strategyId) {
    return undefined
  }
  return dependencies.strategyOrderEventAdapters?.[ownership.strategyId]
}

function createTerminalOrderReconciler({
  state,
  pause,
  strategyOrderEventAdapters,
  defaultOrderEventAdapter,
} = {}) {
  return async ({ order, canonicalFills } = {}) => {
    const registeredOrder = resolveRegisteredOrder({
      state,
      order,
    })
    const ownership = state.registry?.getOwnership?.({
      clientOrderId: registeredOrder?.clientOrderId,
      brokerOrderId: registeredOrder?.brokerOrderId,
    })
    if (!ownership?.strategyId) {
      return toResult({
        error: new Error("Terminal order reconciliation requires explicit registered strategy ownership"),
      })
    }
    const adapter = resolveStrategyOrderEventAdapter({
      dependencies: {
        strategyOrderEventAdapters,
        defaultOrderEventAdapter,
      },
      ownership,
    })
    if (ownership?.strategyId && !adapter) {
      return toResult({
        error: new Error(`Terminal order event has unsupported registered strategy ownership: ${ownership.strategyId}`),
      })
    }
    if (typeof adapter?.reconcileTerminalOrder !== "function") {
      return toResult({
        data: {
          skipped: true,
        },
      })
    }
    const result = await adapter.reconcileTerminalOrder({
      state,
      pause,
      order: registeredOrder,
      ownership,
      canonicalFills,
      replacementAuthorized: state.replacementIntents?.has(registeredOrder.market.symbol) === true,
    })
    return result ?? toResult({ data: { skipped: true } })
  }
}

function createReconcileTerminalOrderFillsTransition({
  broker,
  state,
  pause,
  processExecutionFillTransition,
  strategyOrderEventAdapters,
  defaultOrderEventAdapter,
}) {
  const ordersByBrokerId = new Map()
  const attributedBroker = createProviderAttributedFillHistoryBroker({
    broker,
    state,
    ordersByBrokerId,
  })
  const onTerminalOrderReconciled = createTerminalOrderReconciler({
    state,
    pause,
    strategyOrderEventAdapters,
    defaultOrderEventAdapter,
  })
  const reconcile = makeReconcileTerminalOrderFills({
    broker: attributedBroker,
    processedFillsByOrder: state.processedFillsByOrder,
    pause,
    processExecutionFillTransition,
    onTerminalOrderReconciled,
  })
  return ({ order, eventFill } = {}) => {
    const registeredOrder = resolveRegisteredOrder({
      state,
      order,
    })
    if (!(registeredOrder instanceof CanonicalOrder)) {
      return reconcile({
        order: registeredOrder,
        eventFill,
      })
    }
    if (typeof registeredOrder.brokerOrderId === "string") {
      ordersByBrokerId.set(createBrokerOrderCacheKey({
        marketId: registeredOrder.market.id,
        brokerOrderId: registeredOrder.brokerOrderId,
      }), registeredOrder)
    }
    const attributedEventFill = eventFill === undefined
      ? undefined
      : attachOrderProviderIdentity({
          order: registeredOrder,
          fill: eventFill,
        })
    return reconcile({
      order: registeredOrder,
      eventFill: attributedEventFill,
    })
  }
}

function createWorkflowUserDataEventTransition({
  state,
  logger,
  eventPublisher,
  pairs,
  pause,
  resolveRecoveryManagedCancellation,
  cancelAndReconcileRecoverySells,
  refreshAccountSnapshot,
  getStrategySellPlan,
  evaluateLatestTransition,
  getReconciledBuyExecutionPrice,
  assertReconciledSellExecution,
  completeRecoveryCycle,
  publishRecoveryCycleNotCompleted,
  isStopping,
  onUnownedExternalOrderObserved,
  isCurrentProcessClientOrderId,
  strategyOrderEventAdapters,
  defaultOrderEventAdapter,
  processExecutionFillTransition,
  reconcileTerminalOrderFills,
  reconcileMixedSell,
  latchStrategyStop,
  latchLegacyPositionReducerStop,
}) {
  return createUserDataEventTransition({
    state,
    logger,
    eventPublisher,
    pairs,
    pause,
    resolveRecoveryManagedCancellation,
    cancelAndReconcileRecoverySells,
    refreshAccountSnapshot,
    getStrategySellPlan,
    evaluateLatestTransition,
    getReconciledBuyExecutionPrice,
    assertReconciledSellExecution,
    completeRecoveryCycle,
    publishRecoveryCycleNotCompleted,
    isStopping,
    onUnownedExternalOrderObserved,
    isCurrentProcessClientOrderId,
    strategyOrderEventAdapters,
    defaultOrderEventAdapter,
    processExecutionFillTransition,
    reconcileTerminalOrderFills,
    reconcileMixedSell,
    latchStrategyStop,
    latchLegacyPositionReducerStop,
  })
}


export function makeOrderEventWorkflow(options = {}) {
  const {
    state,
    broker,
    logger,
    eventPublisher,
    strategyOrderEventAdapters,
    defaultOrderEventAdapter,
    pause,
    requireProviderProvenance: requireProviderProvenanceOverride,
    getStrategySellPlan,
    reconcileMixedSell,
    latchStrategyStop,
  } = options
  const processExecutionFillTransition = createProcessExecutionFillTransition({
    state,
    logger,
    eventPublisher,
    strategyOrderEventAdapters,
    defaultOrderEventAdapter,
    broker,
    pause,
    requireProviderProvenance: requireProviderProvenanceOverride,
    resolveRegisteredOrder,
  })
  const reconcileTerminalOrderFills = createReconcileTerminalOrderFillsTransition({
    broker,
    state,
    pause,
    processExecutionFillTransition,
    strategyOrderEventAdapters,
    defaultOrderEventAdapter,
  })
  const processUserDataEventTransition = createWorkflowUserDataEventTransition({
    ...options,
    getStrategySellPlan,
    reconcileMixedSell,
    latchStrategyStop,
    processExecutionFillTransition,
    reconcileTerminalOrderFills,
  })

  return Object.freeze({
    processExecutionFillTransition,
    reconcileTerminalOrderFills,
    processUserDataEventTransition,
  })
}
