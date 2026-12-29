import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { assertProviderIdentityMatches, hasProviderIdentity } from "../domain/orders/provider-provenance.js"
import { toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import {
  mapExecutionInvalidFillData,
  mapExecutionAccountingFailedData,
  mapFillAppliedData,
  mapDuplicateFillData,
} from "../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../application/events/publish-lifecycle-event.js"
import { makeReconcileTerminalOrderFills } from "./reconcile-terminal-order-fills.js"
import { failureResult } from "./recovery-failure.js"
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
  if (ownership?.strategyId) {
    return dependencies.strategyOrderEventAdapters?.[ownership.strategyId]
  }
  return dependencies.defaultOrderEventAdapter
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
function createProcessExecutionFillTransition({
  state,
  logger,
  eventPublisher,
  strategyOrderEventAdapters,
  defaultOrderEventAdapter,
  broker,
  pause,
  requireProviderProvenance,
}) {
  const dependencies = {
    state,
    logger,
    eventPublisher,
    strategyOrderEventAdapters,
    defaultOrderEventAdapter,
    broker,
    pause,
    requireProviderProvenance,
  }
  return (options = {}) => processExecutionFill({
    dependencies,
    ...options,
  })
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

function resolveProviderProvenanceRequirement({
  override,
  strategyOrderEventAdapters,
  defaultOrderEventAdapter,
  broker,
  ownership,
}) {
  const adapter = resolveStrategyOrderEventAdapter({
    dependencies: {
      strategyOrderEventAdapters,
      defaultOrderEventAdapter,
    },
    ownership,
  })
  return override ??
    (adapter?.requiresProviderProvenance === true ||
      hasProviderIdentity({ value: broker }))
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

function publishInvalidExecutionFill({ eventPublisher, order, fill, reason, error }) {
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.EXECUTION_INVALID_FILL,
    dataResult: mapExecutionInvalidFillData({
      order,
      fill,
      reason,
      error,
    }),
  })
}

function getProviderAttributionFailure({
    order,
    fill,
  }) {
  if (!hasProviderIdentity({ value: order })) {
    return {
      error: new Error("Execution fill cannot be attributed to a provider instance: legacy order provenance is missing"),
      stage: "FILL_PROVIDER_PROVENANCE_MISSING",
    }
  }
  const matches = fill.providerInstanceId === order.providerInstanceId &&
    fill.providerType === order.providerType &&
    fill.accountId === order.accountId
  return matches ? null : {
    error: new Error("Canonical Fill provider identity does not match its registered order"),
    stage: "FILL_ORDER_IDENTITY",
  }
}

function validateMissingExecutionFill({
    order,
    fill,
    eventPublisher,
  }) {
  if (fill instanceof Fill) {
    return null
  }
  const error = new TypeError("TRADE event requires a canonical Fill")
  publishInvalidExecutionFill({
    eventPublisher,
    order,
    reason: "MISSING_FILL",
    error,
  })
  return {
    ok: false,
    result: failureResult({
      error,
      category: "REST_RECONCILIATION",
      stage: "STREAM_FILL_MISSING",
      retryable: true,
    }),
  }
}

function executionFillMatchesOrder({
    order,
    fill,
  }) {
  return fill.market.id === order.market.id &&
    fill.side === order.side &&
    fill.brokerOrderId === order.brokerOrderId &&
    (fill.clientOrderId === undefined || fill.clientOrderId === order.clientOrderId)
}

function resolveExecutionFillProviderFailure({
  order,
  fill,
  requireProviderProvenance,
}) {
  const fillHasProviderIdentity = hasProviderIdentity({ value: fill }) ||
    ["providerInstanceId", "providerType", "accountId"].some((field) => fill[field] !== undefined)
  if (!requireProviderProvenance &&
      !hasProviderIdentity({ value: order }) &&
      !fillHasProviderIdentity) {
    return null
  }
  return getProviderAttributionFailure({
    order,
    fill,
  })
}

function validateExecutionFill({ order, fill, eventPublisher, requireProviderProvenance }) {
  const missingFill = validateMissingExecutionFill({
    order,
    fill,
    eventPublisher,
  })
  if (missingFill) {
    return missingFill
  }
  if (!(order instanceof CanonicalOrder)) {
    return {
      ok: false,
      result: failureResult({
        error: new TypeError("Execution fill requires its registered canonical order"),
        category: "OWNERSHIP_INTEGRITY",
        stage: "FILL_ORDER_REGISTRY",
        retryable: false,
      }),
    }
  }
  const providerFailure = resolveExecutionFillProviderFailure({
    order,
    fill,
    requireProviderProvenance,
  })
  const identityMatches = executionFillMatchesOrder({
    order,
    fill,
  })
  if (providerFailure || !identityMatches) {
    const failure = providerFailure ?? {
      error: new Error("Canonical Fill identity does not match its registered order"),
      stage: "FILL_ORDER_IDENTITY",
    }
    publishInvalidExecutionFill({
      eventPublisher,
      order,
      fill,
      reason: "IDENTITY_MISMATCH",
      error: failure.error,
    })
    return {
      ok: false,
      error: failure.error,
      symbol: order.market.symbol,
      failure: {
        category: "OWNERSHIP_INTEGRITY",
        stage: failure.stage,
        retryable: false,
      },
    }
  }
  return {
    ok: true,
    symbol: order.market.symbol,
  }
}

async function pauseForInvalidExecutionFill({
        pause,
        validation,
      }) {
  if (!["FILL_ORDER_IDENTITY", "FILL_PROVIDER_PROVENANCE_MISSING"].includes(validation.failure?.stage)) {
    return
  }
  await pause({
    symbol: validation.symbol,
    reason: "EXECUTION_FILL_ORDER_IDENTITY_MISMATCH",
    error: validation.error,
  })
}

async function handleExecutionAccountingFailure({ accounting, order, fill, ownership, pause, eventPublisher }) {
  const error = accounting?.errors?.[0] ?? new Error("Execution accounting failed")
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.EXECUTION_ACCOUNTING_FAILED,
    dataResult: mapExecutionAccountingFailedData({
      order,
      fill,
      ownership,
      error,
    }),
  })
  await pause({
    symbol: order.market.symbol,
    reason: "EXECUTION_ACCOUNTING_FAILED",
    error,
  })
  return failureResult({
    errors: accounting?.errors ?? [error],
    category: "ACCOUNTING_INTEGRITY",
    stage: "FILL_ACCOUNTING",
    retryable: false,
  })
}

function publishExecutionFillOutcome({
    accounting,
    fill,
    ownership,
    eventPublisher,
  }) {
  if (accounting.data?.applied === true) {
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.FILL_APPLIED,
      dataResult: mapFillAppliedData({
        fill,
        ownership,
      }),
    })
  } else if (accounting.data?.duplicate === true) {
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.EXECUTION_DUPLICATE_FILL,
      dataResult: mapDuplicateFillData({
        fill,
        ownership,
      }),
    })
  }
}

function attachOrderProviderIdentity({
    order,
    fill,
  }) {
  if (!(order instanceof CanonicalOrder) || !(fill instanceof Fill) ||
      !hasProviderIdentity({ value: order })) {
    return fill
  }
  assertProviderIdentityMatches({
    expected: order,
    actual: fill,
    allowMissingActual: true,
    context: "Execution fill provider identity",
  })
  if (hasProviderIdentity({ value: fill })) {
    return fill
  }
  return new Fill({
    tradeId: fill.tradeId,
    brokerOrderId: fill.brokerOrderId,
    clientOrderId: fill.clientOrderId ?? order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: fill.market,
    side: fill.side,
    price: fill.price,
    quantity: fill.quantity,
    quoteQuantity: fill.quoteQuantity,
    liquidityRole: fill.liquidityRole,
    executedAt: fill.executedAt,
    commissions: fill.commissions,
    commissionStatus: fill.commissionStatus,
  })
}

async function applyStrategyExecutionFill({ dependencies, order, fill, ownership } = {}) {
  const adapter = resolveStrategyOrderEventAdapter({
    dependencies,
    ownership,
  })
  if (!adapter || typeof adapter.applyExecutionFill !== "function") {
    return toResult({
      error: new Error(`Execution fill has no registered strategy order-event adapter for ${ownership?.strategyId ?? "unowned order"}`),
    })
  }
  return adapter.applyExecutionFill({
    order,
    fill,
    ownership,
  })
}

async function applyValidatedExecutionFill({ dependencies, order, fill, ownership }) {
  const {
    eventPublisher,
    pause,
  } = dependencies
  if (!ownership?.strategyId) {
    dependencies.logger?.error?.({
      message: "ORDER_STRATEGY_OWNERSHIP_UNRESOLVED",
      code: "ORDER_STRATEGY_OWNERSHIP_UNRESOLVED",
      stage: "FILL_STRATEGY_OWNERSHIP_RESOLUTION",
      strategyId: null,
      strategyOwnershipStatus: "UNRESOLVED",
      symbol: order.market.symbol,
      side: order.side,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId ?? null,
      tradeId: fill.tradeId,
    })
  }
  const accounting = await applyStrategyExecutionFill({
    dependencies,
    order,
    fill,
    ownership,
  })
  if (accounting?.data?.stagedForTerminalReconciliation === true) {
    return toResult({
      data: {
        stagedForTerminalReconciliation: true,
      },
    })
  }
  if (accounting?.ok !== true) {
    return handleExecutionAccountingFailure({
      accounting,
      order,
      fill,
      ownership,
      pause,
      eventPublisher,
    })
  }
  publishExecutionFillOutcome({
    accounting,
    fill,
    ownership,
    eventPublisher,
  })
  return toResult({
    data: {
      applied: accounting.data?.applied === true,
      duplicate: accounting.data?.duplicate === true,
    },
  })
}

async function processExecutionFill({ dependencies, order, fill }) {
  const registeredOrder = resolveRegisteredOrder({
    state: dependencies.state,
    order,
  })
  const attributedFill = attachOrderProviderIdentity({
    order: registeredOrder,
    fill,
  })
  const { eventPublisher, pause } = dependencies
  const ownership = dependencies.state.registry?.getOwnership?.({
    clientOrderId: registeredOrder.clientOrderId,
    brokerOrderId: registeredOrder.brokerOrderId,
  })
  const requireProviderProvenance = resolveProviderProvenanceRequirement({
    override: dependencies.requireProviderProvenance,
    strategyOrderEventAdapters: dependencies.strategyOrderEventAdapters,
    defaultOrderEventAdapter: dependencies.defaultOrderEventAdapter,
    broker: dependencies.broker,
    ownership,
  })
  try {
    const validation = validateExecutionFill({
      order: registeredOrder,
      fill: attributedFill,
      eventPublisher,
      requireProviderProvenance,
    })
    if (!validation.ok) {
      await pauseForInvalidExecutionFill({
        pause,
        validation,
      })
      if (validation.result) {
        return validation.result
      }
      return failureResult({
        error: validation.error,
        category: validation.failure.category,
        stage: validation.failure.stage,
        retryable: validation.failure.retryable,
      })
    }
    return await applyValidatedExecutionFill({
      dependencies,
      order: registeredOrder,
      fill: attributedFill,
      ownership,
    })
  } catch (error) {
    return failureResult({
      error,
      category: "ACCOUNTING_INTEGRITY",
      stage: "FILL_ACCOUNTING",
      retryable: false,
    })
  }
}

/**
 * Coordinate canonical user-data order events and execution-fill application.
 * The caller owns serialization and supplies accounting, cancellation,
 * recovery-cycle and strategy-evaluation transitions.
 */
