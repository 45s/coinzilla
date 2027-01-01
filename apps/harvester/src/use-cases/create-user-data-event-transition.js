/**
 * Shared user-data event transition orchestration.
 *
 * This module owns strategy-neutral event normalization, ownership lookup,
 * queue/commit ordering, and shared event publication. Strategy-specific order
 * lifecycle decisions are delegated to the owning strategy workflow, including
 * Legacy Position Reducer's order-event entry point. Follow-up decomposition should
 * separate event-type handlers only after direct tests preserve ordering,
 * idempotency, ownership, and accounting-commit semantics.
 */

import { CanonicalOrder } from "@coinzilla/entities"

import { compareDecimal, toResult } from "@coinzilla/utils"
import { getOrderLifecycleStatus, logOrderLifecycle } from "../application/logging/order-lifecycle-log.js"
import { failureResult, withFailure } from "../application/recovery/recovery-failure.js"
import { EXTERNAL_ORDERS_POLICIES } from "../domain/external-orders-policy.js"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import {
  mapBrokerExecutionReportData,
  mapExecutionUnownedOrderData,
  mapOrderUpdatedData,
} from "../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../application/events/publish-lifecycle-event.js"

function hasCurrentProcessOrderIdentity({
  isCurrentProcessClientOrderId,
  order,
  event,
} = {}) {
  if (typeof isCurrentProcessClientOrderId !== "function") {
    return true
  }
  return [order.clientOrderId, event.clientOrderId, event.originalClientOrderId]
    .some((clientOrderId) => typeof clientOrderId === "string" &&
      isCurrentProcessClientOrderId(clientOrderId) === true)
}

function isIgnorableExternalOrder({ hasCurrentSessionIdentity, externalOrdersPolicy } = {}) {
  return !hasCurrentSessionIdentity && externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.IGNORE
}

async function requestExternalOrderReconciliation({
  dependencies,
  order,
  symbol,
} = {}) {
  try {
    dependencies.onUnownedExternalOrderObserved({ order })
    return {
      result: toResult({
        data: {
          ignored: true,
          externalOrder: true,
          externalOrderReconciliationPending: true,
        },
      }),
    }
  } catch (error) {
    await dependencies.pause({
      symbol,
      reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
      error,
    })
    return {
      result: failureResult({
        error,
        category: "OWNERSHIP_INTEGRITY",
        stage: "EXTERNAL_ORDER_RECONCILIATION_REQUEST",
        retryable: false,
      }),
    }
  }
}

async function handleBlockedExternalOrder({
  dependencies,
  order,
  symbol,
  hasCurrentSessionIdentity,
  externalOrdersPolicy,
} = {}) {
  if (isIgnorableExternalOrder({
    hasCurrentSessionIdentity,
    externalOrdersPolicy,
  })) {
    return {
      result: toResult({
        data: {
          ignored: true,
          externalOrder: true,
        },
      }),
    }
  }
  if (!hasCurrentSessionIdentity &&
      externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.BLOCK &&
      typeof dependencies.onUnownedExternalOrderObserved === "function") {
    return requestExternalOrderReconciliation({
      dependencies,
      order,
      symbol,
    })
  }
  await dependencies.pause({
    symbol,
    reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
  })
  return {
    result: failureResult({
      error: new Error("Order update does not belong to a Harvester order"),
      category: "OWNERSHIP_INTEGRITY",
      stage: "ORDER_REGISTRY_MATCH",
      retryable: false,
    }),
  }
}

async function handleUnownedOrderEvent({ dependencies, event, order, symbol } = {}) {
  const { eventPublisher, pairs } = dependencies
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.EXECUTION_UNOWNED_ORDER,
    dataResult: mapExecutionUnownedOrderData({ order }),
  })
  const hasCurrentSessionIdentity = hasCurrentProcessOrderIdentity({
    isCurrentProcessClientOrderId: dependencies.isCurrentProcessClientOrderId,
    order,
    event,
  })
  return handleBlockedExternalOrder({
    dependencies,
    order,
    symbol,
    hasCurrentSessionIdentity,
    externalOrdersPolicy: pairs[symbol]?.externalOrdersPolicy ?? EXTERNAL_ORDERS_POLICIES.IGNORE,
  })
}

function getRegisteredOrder({ registry, order } = {}) {
  const byBrokerOrderId = order.brokerOrderId &&
    typeof registry.getOrderByBrokerOrderId === "function"
    ? registry.getOrderByBrokerOrderId({
      brokerOrderId: order.brokerOrderId,
      marketId: order.market.id,
    })
    : undefined
  const byClientOrderId = registry.getOrder?.({
    clientOrderId: order.clientOrderId,
  })
  if (byBrokerOrderId && byClientOrderId &&
      byBrokerOrderId.clientOrderId !== byClientOrderId.clientOrderId) {
    throw new Error("Order event brokerOrderId and clientOrderId identify different registered orders")
  }
  return byBrokerOrderId ?? byClientOrderId
}

function publishOrderUpdatedEvent({ eventPublisher, registry, previousOrder, order, event } = {}) {
  const updatedOrder = getRegisteredOrder({
    registry,
    order: previousOrder ?? order,
  }) ?? previousOrder ?? order
  const ownership = registry.getOwnership({
    clientOrderId: updatedOrder.clientOrderId,
    brokerOrderId: updatedOrder.brokerOrderId,
    marketId: updatedOrder.market.id,
  })
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.ORDER_UPDATED,
    dataResult: mapOrderUpdatedData({
      order: updatedOrder,
      executionType: event.executionType,
      evidence: event.brokerEvidence,
      ownership,
    }),
  })
}

async function prepareOrderEvent({ dependencies, event } = {}) {
  const { state, eventPublisher } = dependencies
  if (event?.eventType === "executionReport" && event?.brokerEvidence) {
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.BROKER_EXECUTION_REPORT,
      dataResult: mapBrokerExecutionReportData({ evidence: event.brokerEvidence }),
    })
  }
  const order = event?.executedOrder
  if (!(order instanceof CanonicalOrder)) {
    if (event?.eventType === "executionReport") {
      return {
        result: failureResult({
          error: new TypeError("Execution report requires canonical executedOrder"),
          category: "OWNERSHIP_INTEGRITY",
          stage: "CANONICAL_ORDER_VALIDATION",
          retryable: false,
        }),
      }
    }
    return { result: toResult({ data: { ignored: true } }) }
  }
  const { market: { symbol } } = order
  const previousOrder = getRegisteredOrder({
    registry: state.registry,
    order,
  })
  const update = state.registry.applyUpdate({ order })
  if (update.unknown) {
    return handleUnownedOrderEvent({
      dependencies,
      event,
      order,
      symbol,
    })
  }
  state.registry = update.registry
  const registeredOrder = getRegisteredOrder({
    registry: state.registry,
    order,
  }) ?? order
  if (update.applied === true) {
    publishOrderUpdatedEvent({
      eventPublisher,
      registry: state.registry,
      previousOrder,
      order: registeredOrder,
      event,
    })
  }
  return {
    order,
    registeredOrder,
    symbol,
    update,
    previousOrder,
  }
}

async function handlePreFillRecoveryState({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, pause, resolveRecoveryManagedCancellation } = dependencies
  if (state.reconciledTerminalOrderClientIds.delete(order.clientOrderId)) {
    return toResult({ data: { ignored: true,
      terminalStateAlreadyReconciled: true } })
  }
  if (recoveryMode && ["CANCELED", "EXPIRED", "REJECTED"].includes(order.status) &&
      state.unrequestedTerminalOrderClientIds.has(order.clientOrderId)) {
    const error = new Error(`Recovered Harvester order reached a terminal exchange state without a durable cancellation intent: ${order.clientOrderId}`)
    await pause({ symbol,
      reason: "UNREQUESTED_TERMINAL_ORDER_STATE_DURING_RECOVERY",
      error })
    return failureResult({
      error,
      category: "OWNERSHIP_INTEGRITY",
      stage: "UNREQUESTED_TERMINAL_ORDER_STATE",
      retryable: false,
    })
  }
  if (recoveryMode && order.status === "CANCELED" &&
      compareDecimal({ left: order.executedQuantity.amount,
        right: "0" }) === 0) {
    if (resolveRecoveryManagedCancellation({ order })) {
      state.deferredEvaluations.add(symbol)
    }
  }
  return null
}


async function reconcileEventFills({ dependencies, order, event, terminalFillsReconciled } = {}) {
  const { processExecutionFillTransition, reconcileTerminalOrderFills } = dependencies
  const terminalOrder = ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(order.status)
  if (event.executionType === "TRADE" && (!terminalOrder || terminalFillsReconciled)) {
    const fillResult = await processExecutionFillTransition({
      order,
      fill: event.fill,
    })
    if (!fillResult.ok) {
      return fillResult
    }
  }
  if (!terminalFillsReconciled && terminalOrder) {
    const terminal = await reconcileTerminalOrderFills({
      order,
      ...(event.executionType === "TRADE" ? { eventFill: event.fill } : {}),
    })
    if (!terminal?.ok) {
      return terminal
    }
  }
  return null
}

function handleStaleCancellationAfterFill({ dependencies, order, state } = {}) {
  if (order.status !== "CANCELED") {
    return null
  }
  const reconciledOrder = getRegisteredOrder({
    registry: state.registry,
    order,
  })
  if (reconciledOrder?.status !== "FILLED") {
    return null
  }
  logOrderLifecycle({
    logger: dependencies.logger,
    order: reconciledOrder,
    status: "STALE_CANCEL_IGNORED",
    method: "system",
  })
  return toResult({
    data: {
      ignored: true,
      staleCancellationAfterFill: true,
    },
  })
}

async function replaceDuplicateStaleSell({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, cancelAndReconcileRecoverySells, evaluateLatestTransition } = dependencies
  const replaceable = !recoveryMode &&
    order.side === "SELL" &&
    ["OPEN", "PARTIALLY_FILLED"].includes(order.status) &&
    order.brokerOrderId &&
    state.replacementIntents.has(symbol)
  if (!replaceable) {
    return null
  }
  const cancellation = await cancelAndReconcileRecoverySells({
    symbol,
    marketId: order.market.id,
  })
  if (!cancellation.ok) {
    return withFailure(cancellation, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  if (cancellation.data?.deferred === true) {
    return toResult({
      data: {
        ignored: true,
        replacementDeferred: true,
      },
    })
  }
  state.replacementIntents.delete(symbol)
  const replacement = await evaluateLatestTransition({ symbol })
  if (!replacement.ok) {
    return withFailure(replacement, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_REPLACEMENT",
      retryable: true,
    })
  }
  return toResult({
    data: {
      ignored: true,
      recoverySellReplaced: true,
      ...replacement.data,
    },
  })
}

async function handleDuplicateOrStaleUpdate({
  dependencies,
  order,
  symbol,
  update,
  recoveryMode,
  event,
} = {}) {
  const { state } = dependencies
  if (!update.duplicate && !update.stale) {
    return null
  }
  if (update.stale) {
    const staleCancellation = handleStaleCancellationAfterFill({
      dependencies,
      order,
      state,
    })
    if (staleCancellation) {
      return staleCancellation
    }
  }
  const isUnprocessedFill = order.status === "FILLED" &&
    !state.completedOrderTransitions.has(order.clientOrderId)
  if (isUnprocessedFill) {
    return null
  }
  const registeredOrder = getRegisteredOrder({
    registry: state.registry,
    order,
  }) ?? order
  const terminalOrder = ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(order.status)
  if (event.executionType === "TRADE" || terminalOrder) {
    const fillResult = await reconcileEventFills({
      dependencies,
      order: terminalOrder ? order : registeredOrder,
      event,
      terminalFillsReconciled: false,
    })
    if (fillResult) {
      return fillResult
    }
  }
  const replacement = await replaceDuplicateStaleSell({
    dependencies,
    order: registeredOrder,
    symbol,
    recoveryMode,
  })
  if (replacement) {
    return replacement
  }
  return toResult({
    data: {
      ignored: true,
    },
  })
}

async function handleOrderStatus({ dependencies, order, symbol, recoveryMode } = {}) {
  const ownership = dependencies.state.registry.getOwnership?.({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    marketId: order.market.id,
  })
  if (!ownership?.strategyId) {
    dependencies.logger?.error?.({
      message: "ORDER_STRATEGY_OWNERSHIP_UNRESOLVED",
      code: "ORDER_STRATEGY_OWNERSHIP_UNRESOLVED",
      stage: "ORDER_STATUS_STRATEGY_OWNERSHIP_RESOLUTION",
      strategyId: null,
      strategyOwnershipStatus: "UNRESOLVED",
      reason: "Registered order has no durable strategy owner; no strategy adapter was selected.",
      symbol,
      side: order.side,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId ?? null,
    })
    throw new TypeError("Registered order status requires explicit strategy ownership")
  }
  const adapter = dependencies.strategyOrderEventAdapters?.[ownership.strategyId]
  if (!adapter) {
    throw new TypeError(`Strategy-owned order status has no registered strategy adapter: ${ownership.strategyId}`)
  }
  if (typeof adapter?.handleOrderStatus !== "function") {
    return null
  }
  return await adapter.handleOrderStatus({
    dependencies,
    order,
    symbol,
    recoveryMode,
  }) ?? null
}

async function prepareUserDataEventTransition({
  dependencies,
  event,
  recoveryMode,
  terminalFillsReconciled,
} = {}) {
  const prepared = await prepareOrderEvent({
    dependencies,
    event,
  })
  if (prepared.result) {
    return {
      result: prepared.result,
    }
  }
  const { order, registeredOrder, symbol, update, previousOrder } = prepared
  const recoveryGuard = await handlePreFillRecoveryState({
    dependencies,
    order,
    symbol,
    recoveryMode,
  })
  if (recoveryGuard) {
    return {
      result: recoveryGuard,
    }
  }
  const duplicateResult = await handleDuplicateOrStaleUpdate({
    dependencies,
    order,
    symbol,
    update,
    recoveryMode,
    event,
  })
  if (duplicateResult) {
    return {
      result: duplicateResult,
    }
  }
  const fillResult = await reconcileEventFills({
    dependencies,
    order,
    event,
    terminalFillsReconciled,
  })
  if (fillResult) {
    return {
      result: fillResult,
    }
  }
  return {
    order,
    registeredOrder,
    symbol,
    update,
    previousOrder,
  }
}

function markCompletedOrderTransition({ state, order } = {}) {
  if (order.status !== "FILLED") {
    return null
  }
  if (state.completedOrderTransitions.has(order.clientOrderId)) {
    return toResult({
      data: {
        ignored: true,
      },
    })
  }
  state.completedOrderTransitions.add(order.clientOrderId)
  return null
}

function publishOrderLifecycleUpdate({ dependencies, order, previousOrder, update } = {}) {
  if (update.applied !== true) {
    return
  }
  const reconciledOrder = getRegisteredOrder({
    registry: dependencies.state.registry,
    order,
  }) ?? order
  const lifecycleStatus = getOrderLifecycleStatus({
    order: reconciledOrder,
    previousOrder,
  })
  if (!lifecycleStatus) {
    return
  }
  const ownership = dependencies.state.registry.getOwnership?.({
    clientOrderId: reconciledOrder.clientOrderId,
    brokerOrderId: reconciledOrder.brokerOrderId,
  })
  logOrderLifecycle({
    logger: dependencies.logger,
    order: reconciledOrder,
    ownership,
    status: lifecycleStatus,
  })
}

async function processUserDataEventTransition({
  dependencies,
  event,
  recoveryMode = false,
  terminalFillsReconciled = false,
} = {}) {
  const { state } = dependencies
  try {
    const prepared = await prepareUserDataEventTransition({
      dependencies,
      event,
      recoveryMode,
      terminalFillsReconciled,
    })
    if (prepared.result) {
      return prepared.result
    }
    const { order, registeredOrder, symbol, update, previousOrder } = prepared
    publishOrderLifecycleUpdate({
      dependencies,
      order,
      previousOrder,
      update,
    })
    const completedTransition = markCompletedOrderTransition({
      state,
      order,
    })
    if (completedTransition) {
      return completedTransition
    }
    const statusResult = await handleOrderStatus({
      dependencies,
      order: registeredOrder ?? order,
      symbol,
      recoveryMode,
    })
    if (statusResult) {
      return statusResult
    }
    if (recoveryMode) {
      state.deferredEvaluations.add(symbol)
    }
    return toResult({
      data: {
        order,
        reevaluate: true,
      },
    })
  } catch (error) {
    return failureResult({
      error,
      category: "ACCOUNTING_INTEGRITY",
      stage: "UNCLASSIFIED_ORDER_EVENT_TRANSITION",
      retryable: false,
    })
  }
}

/**
 * Create the shared user-data event transition handler.
 *
 * @param {object} [dependencies] - Event queue, order registry, strategy dispatch and lifecycle publication ports.
 * @returns {Function} Handler that applies one normalized user-data event through the serialized transition boundary.
 */
export function createUserDataEventTransition(dependencies = {}) {
  return (options = {}) => processUserDataEventTransition({ dependencies,
    ...options })
}
