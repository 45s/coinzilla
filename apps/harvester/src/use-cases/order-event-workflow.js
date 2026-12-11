import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { assertProviderIdentityMatches, hasProviderIdentity } from "../domain/orders/provider-provenance.js"
import { toResult } from "@coinzilla/utils"
import { isLegacyPositionReducerStrategyId, StrategyId } from "../shared/domain/strategy-ids.js"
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


function resolveRegisteredOrder({ state, order }) {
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

function isLegacyPositionReducerTerminalSell({ ownership, order } = {}) {
  return isLegacyPositionReducerStrategyId(ownership?.strategyId) && order?.side === "SELL"
}

async function pauseAndLatchLegacyPositionReducerTerminalFailure({
  pause,
  latchLegacyPositionReducerStop,
  order,
  reason,
  error,
} = {}) {
  let failure = error
  try {
    if (typeof latchLegacyPositionReducerStop !== "function") {
      throw new Error("Legacy Position Reducer terminal reconciliation requires the durable global STOP workflow")
    }
    const stopped = await latchLegacyPositionReducerStop({
      order,
      reason,
      error,
    })
    if (stopped?.ok !== true || stopped.data?.durable !== true) {
      throw stopped?.errors?.[0] ??
        new Error("Legacy Position Reducer terminal reconciliation STOP was not durably acknowledged")
    }
  } catch (stopError) {
    failure = new AggregateError(
      [error, stopError],
      "Legacy Position Reducer terminal reconciliation failed and its global STOP could not be confirmed",
    )
  }
  await pause({
    symbol: order.market.symbol,
    reason,
    error: failure,
  })
  return toResult({ error: failure })
}

function resolveUnfilledLegacyPositionReducerTerminalFailure({
  order,
  result,
  canonicalFills,
  replacementAuthorized,
}) {
  const replacementCanContinue = replacementAuthorized &&
    (canonicalFills.length === 0 || result.data?.profitability?.eligible === true)
  if (replacementCanContinue) {
    return null
  }
  return {
    reason: "RS_TERMINAL_SELL_NOT_FILLED_STOP",
    error: new Error(`Legacy Position Reducer terminal SELL ended as ${order.status}; the cycle remains unresolved`),
  }
}

function resolveLegacyPositionReducerTerminalFailure({
  order,
  result,
  canonicalFills = [],
  replacementAuthorized = false,
} = {}) {
  if (result?.ok !== true) {
    return {
      reason: "RS_TERMINAL_MIXED_SELL_RECONCILIATION_FAILED",
      error: result?.errors?.[0] ??
        new Error("Legacy Position Reducer terminal mixed-SELL reconciliation failed"),
    }
  }
  if (order.status !== "FILLED") {
    return resolveUnfilledLegacyPositionReducerTerminalFailure({
      order,
      result,
      canonicalFills,
      replacementAuthorized,
    })
  }
  if (result.data?.profitability?.eligible !== true) {
    return {
      reason: "RS_TERMINAL_SELL_PROFITABILITY_STOP",
      error: new Error("Legacy Position Reducer FILLED SELL did not meet the approved realized-profitability threshold"),
    }
  }
  return null
}

async function reconcileLegacyPositionReducerTerminalSell({
  order,
  canonicalFills,
  pause,
  latchLegacyPositionReducerStop,
  reconcileLegacyPositionReducerMixedSell,
  replacementAuthorized = false,
} = {}) {
  if (typeof reconcileLegacyPositionReducerMixedSell !== "function") {
    return pauseAndLatchLegacyPositionReducerTerminalFailure({
      pause,
      latchLegacyPositionReducerStop,
      order,
      reason: "RS_TERMINAL_MIXED_SELL_RECONCILIATION_UNAVAILABLE",
      error: new Error("Legacy Position Reducer terminal SELL requires the mixed-SELL accounting workflow"),
    })
  }
  const result = await reconcileLegacyPositionReducerMixedSell({
    order,
    canonicalFills,
    replacementAuthorized,
  })
  const failure = resolveLegacyPositionReducerTerminalFailure({
    order,
    result,
    canonicalFills,
    replacementAuthorized,
  })
  if (failure) {
    return pauseAndLatchLegacyPositionReducerTerminalFailure({
      pause,
      latchLegacyPositionReducerStop,
      order,
      ...failure,
    })
  }
  return result
}

async function reconcileAggressiveGridBuyTerminalOrder({
  state,
  pause,
  reconcileAggressiveGridBuyOrderTerminal,
  order,
  ownership,
  canonicalFills,
} = {}) {
  if (ownership?.strategyId !== StrategyId.COIN_GRABBER_AGGRESSIVE ||
      ownership.purpose !== "GRID_BUY" ||
      order?.side !== "BUY") {
    return undefined
  }
  if (typeof reconcileAggressiveGridBuyOrderTerminal !== "function") {
    const error = new Error("GC grid BUY terminal reconciliation workflow is unavailable")
    await pause({
      symbol: order.market.symbol,
      reason: "AGGRESSIVE_GRID_BUY_TERMINAL_RECONCILIATION_FAILED",
      error,
    })
    return toResult({ error })
  }
  const result = await reconcileAggressiveGridBuyOrderTerminal({
    order,
    ownership,
    canonicalFills,
  })
  if (result?.ok !== true) {
    const error = result?.errors?.[0] ??
      new Error("GC grid BUY terminal fill history was not reconciled")
    await pause({
      symbol: order.market.symbol,
      reason: "AGGRESSIVE_GRID_BUY_TERMINAL_RECONCILIATION_FAILED",
      error,
    })
    return result?.ok === false ? result : toResult({ error })
  }
  state.reconciledTerminalOrderClientIds.add(order.clientOrderId)
  return result
}

async function reconcileAggressiveGridSellTerminalOrder({
  state,
  pause,
  reconcileAggressiveGridSellOrderTerminal,
  order,
  ownership,
  canonicalFills,
} = {}) {
  if (ownership?.strategyId !== StrategyId.COIN_GRABBER_AGGRESSIVE ||
      ownership.purpose !== "GRID_SELL" ||
      order?.side !== "SELL") {
    return undefined
  }
  if (typeof reconcileAggressiveGridSellOrderTerminal !== "function") {
    const error = new Error("GC grid SELL terminal reconciliation workflow is unavailable")
    await pause({
      symbol: order.market.symbol,
      reason: "AGGRESSIVE_GRID_SELL_TERMINAL_RECONCILIATION_FAILED",
      error,
    })
    return toResult({ error })
  }
  const result = await reconcileAggressiveGridSellOrderTerminal({
    order,
    ownership,
    canonicalFills,
  })
  if (result?.ok !== true) {
    const error = result?.errors?.[0] ??
      new Error("GC grid SELL terminal fill history was not reconciled")
    await pause({
      symbol: order.market.symbol,
      reason: "AGGRESSIVE_GRID_SELL_TERMINAL_RECONCILIATION_FAILED",
      error,
    })
    return result?.ok === false ? result : toResult({ error })
  }
  state.reconciledTerminalOrderClientIds.add(order.clientOrderId)
  return result
}

function createTerminalOrderReconciler({
  state,
  pause,
  reconcileAggressiveGridBuyOrderTerminal,
  reconcileAggressiveGridSellOrderTerminal,
  reconcileLegacyPositionReducerMixedSell,
  latchLegacyPositionReducerStop,
} = {}) {
  return async ({ order, canonicalFills } = {}) => {
    const ownership = state.registry?.getOwnership?.({
      clientOrderId: order?.clientOrderId,
      brokerOrderId: order?.brokerOrderId,
    })
    const aggressiveResult = await reconcileAggressiveGridBuyTerminalOrder({
      state,
      pause,
      reconcileAggressiveGridBuyOrderTerminal,
      order,
      ownership,
      canonicalFills,
    })
    if (aggressiveResult !== undefined) {
      return aggressiveResult
    }
    const aggressiveSellResult = await reconcileAggressiveGridSellTerminalOrder({
      state,
      pause,
      reconcileAggressiveGridSellOrderTerminal,
      order,
      ownership,
      canonicalFills,
    })
    if (aggressiveSellResult !== undefined) {
      return aggressiveSellResult
    }
    if (!isLegacyPositionReducerTerminalSell({
      ownership,
      order,
    })) {
      return toResult({
        data: {
          skipped: true,
        },
      })
    }
    const result = await reconcileLegacyPositionReducerTerminalSell({
      order,
      canonicalFills,
      pause,
      latchLegacyPositionReducerStop,
      reconcileLegacyPositionReducerMixedSell,
      replacementAuthorized: state.replacementIntents?.has(order.market.symbol) === true,
    })
    if (result?.ok === true) {
      state.reconciledTerminalOrderClientIds.add(order.clientOrderId)
    }
    return result
  }
}

function createReconcileTerminalOrderFillsTransition({
  broker,
  state,
  pause,
  processExecutionFillTransition,
  reconcileAggressiveGridBuyOrderTerminal,
  reconcileAggressiveGridSellOrderTerminal,
  reconcileLegacyPositionReducerMixedSell,
  latchLegacyPositionReducerStop,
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
    reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal,
    reconcileLegacyPositionReducerMixedSell,
    latchLegacyPositionReducerStop,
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
  eventPublisher,
  updateTradingAccounting,
  updateAggressiveTradingAccounting,
  resolveAggressiveSellFillAllocations,
  updateLegacyPositionReducerAccounting,
  recordBuyExecutionFill,
  recordSellExecutionFill,
  pause,
  requireProviderProvenance,
}) {
  const dependencies = {
    state,
    eventPublisher,
    updateTradingAccounting,
    updateAggressiveTradingAccounting,
    resolveAggressiveSellFillAllocations,
    updateLegacyPositionReducerAccounting,
    recordBuyExecutionFill,
    recordSellExecutionFill,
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
  getLegacyPositionReducerSellPlan,
  evaluateLatestTransition,
  getReconciledBuyExecutionPrice,
  assertReconciledSellExecution,
  completeRecoveryCycle,
  publishRecoveryCycleNotCompleted,
  isStopping,
  onUnownedExternalOrderObserved,
  isCurrentProcessClientOrderId,
  handleStrategyOrderStatus,
  processExecutionFillTransition,
  reconcileTerminalOrderFills,
  reconcileLegacyPositionReducerMixedSell,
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
    getLegacyPositionReducerSellPlan,
    evaluateLatestTransition,
    getReconciledBuyExecutionPrice,
    assertReconciledSellExecution,
    completeRecoveryCycle,
    publishRecoveryCycleNotCompleted,
    isStopping,
    onUnownedExternalOrderObserved,
    isCurrentProcessClientOrderId,
    handleStrategyOrderStatus,
    processExecutionFillTransition,
    reconcileTerminalOrderFills,
    reconcileLegacyPositionReducerMixedSell,
    latchLegacyPositionReducerStop,
  })
}

function resolveProviderProvenanceRequirement({
  override,
  updateTradingAccounting,
  broker,
}) {
  return override ??
    (updateTradingAccounting?.requiresProviderProvenance === true || hasProviderIdentity({ value: broker }))
}

export function makeOrderEventWorkflow(options = {}) {
  const {
    state,
    broker,
    eventPublisher,
    updateTradingAccounting,
    updateAggressiveTradingAccounting,
    resolveAggressiveSellFillAllocations,
    reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal,
    updateLegacyPositionReducerAccounting,
    recordBuyExecutionFill,
    recordSellExecutionFill,
    pause,
    requireProviderProvenance: requireProviderProvenanceOverride,
    reconcileLegacyPositionReducerMixedSell,
    latchLegacyPositionReducerStop,
    getLegacyPositionReducerSellPlan,
  } = options
  const requireProviderProvenance = resolveProviderProvenanceRequirement({
    override: requireProviderProvenanceOverride,
    updateTradingAccounting,
    broker,
  })
  const processExecutionFillTransition = createProcessExecutionFillTransition({
    state,
    eventPublisher,
    updateTradingAccounting,
    updateAggressiveTradingAccounting,
    resolveAggressiveSellFillAllocations,
    updateLegacyPositionReducerAccounting,
    recordBuyExecutionFill,
    recordSellExecutionFill,
    pause,
    requireProviderProvenance,
  })
  const reconcileTerminalOrderFills = createReconcileTerminalOrderFillsTransition({
    broker,
    state,
    pause,
    processExecutionFillTransition,
    reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal,
    reconcileLegacyPositionReducerMixedSell,
    latchLegacyPositionReducerStop,
  })
  const processUserDataEventTransition = createWorkflowUserDataEventTransition({
    ...options,
    getLegacyPositionReducerSellPlan,
    reconcileLegacyPositionReducerMixedSell,
    latchLegacyPositionReducerStop,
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

async function handleExecutionAccountingFailure({ accounting, order, fill, pause, eventPublisher }) {
  const error = accounting?.errors?.[0] ?? new Error("Execution accounting failed")
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.EXECUTION_ACCOUNTING_FAILED,
    dataResult: mapExecutionAccountingFailedData({
      order,
      fill,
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

function recordExecutionFillIdentity({ state, order, fill, recordBuyExecutionFill, recordSellExecutionFill }) {
  const {symbol} = order.market
  if (fill.side === "BUY") {
    recordBuyExecutionFill({
      fill,
    })
    state.completedRecoverySellSymbols.delete(symbol)
    state.completedRecoverySellOrdersBySymbol.delete(symbol)
  }
  if (fill.side === "SELL") {
    recordSellExecutionFill({
      fill,
    })
  }
}

function publishExecutionFillOutcome({
    accounting,
    fill,
    eventPublisher,
  }) {
  if (accounting.data?.applied === true) {
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.FILL_APPLIED,
      dataResult: mapFillAppliedData({
        fill,
      }),
    })
  } else if (accounting.data?.duplicate === true) {
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.EXECUTION_DUPLICATE_FILL,
      dataResult: mapDuplicateFillData({
        fill,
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

async function resolveAggressiveFillAccounting({
  updateAggressiveTradingAccounting,
  resolveAggressiveSellFillAllocations,
  fill,
  order,
  ownership,
  isLegacyPositionReducerOwned,
} = {}) {
  if (typeof updateAggressiveTradingAccounting !== "function") {
    return {
      isLegacyPositionReducerOwned,
      accounting: toResult({
        error: new Error("GC-aggressive accounting workflow is unavailable for a GC-owned fill"),
      }),
    }
  }
  let allocations = []
  try {
    if (fill.side === "SELL") {
      if (typeof resolveAggressiveSellFillAllocations !== "function") {
        throw new Error("GC-aggressive SELL accounting requires the Aggressive strategy allocation capability")
      }
      allocations = resolveAggressiveSellFillAllocations({
        fill,
        inventoryLotId: ownership.inventoryLotId,
      })
    }
  } catch (error) {
    return {
      isLegacyPositionReducerOwned,
      accounting: toResult({ error }),
    }
  }
  return {
    isLegacyPositionReducerOwned,
    accounting: await updateAggressiveTradingAccounting({
      fill,
      order,
      ownership,
      allocations,
    }),
  }
}

function createStagedLegacyPositionReducerSellAccounting({ isLegacyPositionReducerOwned } = {}) {
  return {
    isLegacyPositionReducerOwned,
    accounting: toResult({
      data: {
        stagedForTerminalReconciliation: true,
      },
    }),
  }
}

async function resolveExecutionFillAccounting({ dependencies, order, fill }) {
  const {
    state,
    updateTradingAccounting,
    updateAggressiveTradingAccounting,
    resolveAggressiveSellFillAllocations,
    updateLegacyPositionReducerAccounting,
  } = dependencies
  const ownership = state.registry?.getOwnership?.({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const isLegacyPositionReducerOwned = isLegacyPositionReducerStrategyId(ownership?.strategyId)
  if (isLegacyPositionReducerOwned && fill.side === "SELL") {
    return createStagedLegacyPositionReducerSellAccounting({ isLegacyPositionReducerOwned })
  }
  if (isLegacyPositionReducerOwned && typeof updateLegacyPositionReducerAccounting !== "function") {
    return {
      isLegacyPositionReducerOwned,
      accounting: toResult({
        error: new Error("Legacy Position Reducer BUY accounting workflow is unavailable for an LPR-owned fill"),
      }),
    }
  }
  if (isLegacyPositionReducerOwned) {
    return {
      isLegacyPositionReducerOwned,
      accounting: await updateLegacyPositionReducerAccounting({
        fill,
        order,
        ownership,
      }),
    }
  }
  if (ownership?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE) {
    return resolveAggressiveFillAccounting({
      updateAggressiveTradingAccounting,
      resolveAggressiveSellFillAllocations,
      fill,
      order,
      ownership,
      isLegacyPositionReducerOwned,
    })
  }
  if (ownership && ownership.strategyId !== StrategyId.COIN_GRABBER) {
    return resolveUnsupportedStrategyFillAccounting({
      ownership,
      isLegacyPositionReducerOwned,
    })
  }
  return resolveConservativeFillAccounting({
    updateTradingAccounting,
    fill,
    isLegacyPositionReducerOwned,
  })
}

function resolveUnsupportedStrategyFillAccounting({
  ownership,
  isLegacyPositionReducerOwned,
} = {}) {
  return {
    isLegacyPositionReducerOwned,
    accounting: toResult({
      error: new Error(`Execution fill has unsupported registered strategy ownership: ${ownership.strategyId}`),
    }),
  }
}

async function resolveConservativeFillAccounting({
  updateTradingAccounting,
  fill,
  isLegacyPositionReducerOwned,
} = {}) {
  return {
    isLegacyPositionReducerOwned,
    accounting: await updateTradingAccounting({ fill }),
  }
}

function stageLegacyPositionReducerSellExecutionFill({
  accounting,
  isLegacyPositionReducerOwned,
  recordSellExecutionFill,
  fill,
} = {}) {
  if (!isLegacyPositionReducerOwned || accounting?.data?.stagedForTerminalReconciliation !== true) {
    return undefined
  }
  if (typeof recordSellExecutionFill !== "function") {
    return toResult({
      error: new TypeError("Legacy Position Reducer SELL staging requires the canonical execution-fill recorder"),
    })
  }
  recordSellExecutionFill({ fill })
  return toResult({ data: { stagedForTerminalReconciliation: true } })
}

async function applyValidatedExecutionFill({ dependencies, order, fill }) {
  const {
    state,
    eventPublisher,
    recordBuyExecutionFill,
    recordSellExecutionFill,
    pause,
  } = dependencies
  const { accounting, isLegacyPositionReducerOwned } = await resolveExecutionFillAccounting({
    dependencies,
    order,
    fill,
  })
  const stagedResult = stageLegacyPositionReducerSellExecutionFill({
    accounting,
    isLegacyPositionReducerOwned,
    recordSellExecutionFill,
    fill,
  })
  if (stagedResult) {
    return stagedResult.ok
      ? stagedResult
      : handleExecutionAccountingFailure({
          accounting: stagedResult,
          order,
          fill,
          pause,
          eventPublisher,
        })
  }
  if (!accounting?.ok) {
    return handleExecutionAccountingFailure({
      accounting,
      order,
      fill,
      pause,
      eventPublisher,
    })
  }
  if (!isLegacyPositionReducerOwned) {
    recordExecutionFillIdentity({
      state,
      order,
      fill,
      recordBuyExecutionFill,
      recordSellExecutionFill,
    })
  }
  publishExecutionFillOutcome({
    accounting,
    fill,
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
  try {
    const validation = validateExecutionFill({
      order: registeredOrder,
      fill: attributedFill,
      eventPublisher,
      requireProviderProvenance: dependencies.requireProviderProvenance,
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
