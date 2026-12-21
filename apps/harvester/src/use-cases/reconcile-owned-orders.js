/**
 * Shared owned-order reconciliation workflows.
 *
 * Coordinates canonical snapshots, registry parity, pending acknowledgements,
 * active-order fill-history reconciliation, and terminal-fill handoff. These
 * paths share the same owned-order identity and snapshot consistency contract.
 * Follow-up #2106 should isolate active fill-history reconciliation from general
 * snapshot/acknowledgement reconciliation while retaining one parity boundary.
 */

import { CanonicalOrder } from "@coinzilla/entities"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { failureResult, recoveryFailureError, withFailure } from "./recovery-failure.js"

function validateCurrentOrderSnapshotIdentity({ context, currentOrder, snapshotOrderIds }) {
  context.affectedSymbol = currentOrder.market.symbol
  if (!currentOrder.brokerOrderId || !snapshotOrderIds.has(currentOrder.brokerOrderId)) {
    throw recoveryFailureError(
      new Error("Order registry changed while REST reconciliation was in progress"),
      "ORDER_TRANSITION",
      "REST_STREAM_REGISTRY_RACE",
      true,
    )
  }
}

function validateSnapshotProcessedFillParity({ context, ownedOrder, fillIds }) {
  const processedFillIds = context.state.processedFillIdsByOrder.get(ownedOrder.brokerOrderId) ?? new Set()
  for (const fillId of processedFillIds) {
    if (!fillIds.has(fillId)) {
      throw recoveryFailureError(
        new Error(`REST fill history is missing previously processed execution ID ${fillId}`),
        "ACCOUNTING_INTEGRITY",
        "REST_STREAM_JOURNAL_FILL_PARITY",
        false,
      )
    }
  }
}

function validateSnapshotExecutionParity({ context, snapshot }) {
  const { ownedOrder, historyOrder, fillIds } = snapshot
  context.affectedSymbol = ownedOrder.market.symbol
  const currentOrder = context.state.registry.orders.find(
    (order) => order.brokerOrderId === ownedOrder.brokerOrderId,
  )
  if (!currentOrder) {
    throw recoveryFailureError(
      new Error(`Owned order disappeared from the registry during REST reconciliation: ${ownedOrder.brokerOrderId}`),
      "OWNERSHIP_INTEGRITY",
      "REST_STREAM_ORDER_OWNERSHIP",
      false,
    )
  }
  if (compareDecimal({
    left: historyOrder.executedQuantity.amount,
    right: currentOrder.executedQuantity.amount,
  }) < 0) {
    throw recoveryFailureError(
      new Error(`REST order history is behind the registered cumulative execution quantity for ${ownedOrder.brokerOrderId}`),
      "REST_RECONCILIATION",
      "REST_STREAM_EXECUTION_LAG",
      true,
    )
  }
  validateSnapshotProcessedFillParity({
    context,
    ownedOrder,
    fillIds,
  })
}

/** Apply validated broker snapshots and reconcile pending owned-order acknowledgements. */
function validateOwnedOrderSnapshotParity({
  context,
  snapshots,
  requestedSymbols = null,
  requestedClientOrderIds = null,
  initialRegistryClientOrderIds = null,
}) {
  const snapshotOrderIds = new Set(snapshots.map(({ ownedOrder }) => ownedOrder.brokerOrderId))
  const currentOrders = context.state.registry.orders.filter((order) =>
    (requestedSymbols === null || requestedSymbols.has(order.market.symbol)) &&
    (requestedClientOrderIds === null || requestedClientOrderIds.has(order.clientOrderId)))
  const newlyAddedOrders = initialRegistryClientOrderIds === null
    ? []
    : context.state.registry.orders.filter((order) =>
      (requestedSymbols === null || requestedSymbols.has(order.market.symbol)) &&
      !initialRegistryClientOrderIds.has(order.clientOrderId))
  for (const currentOrder of [...currentOrders, ...newlyAddedOrders]) {
    validateCurrentOrderSnapshotIdentity({
      context,
      currentOrder,
      snapshotOrderIds,
    })
  }
  for (const snapshot of snapshots) {
    validateSnapshotExecutionParity({
      context,
      snapshot,
    })
  }
}

async function applyOwnedOrderSnapshotFills({ context, ownedOrder, currentOrder, fills }) {
  for (const fill of fills) {
    const processed = await context.processExecutionFillTransition({
      order: currentOrder,
      fill,
    })
    if (!processed.ok) {
      const error = processed.errors?.[0] ?? new Error("Recovered fill could not be applied")
      await context.pause({
        symbol: ownedOrder.market.symbol,
        reason: "REST_FILL_RECONCILIATION_FAILED",
        error,
      })
      return withFailure(
        toResult({ errors: processed.errors ?? [error] }),
        processed.failure ?? {
          category: "ACCOUNTING_INTEGRITY",
          stage: "REST_FILL_ACCOUNTING",
          retryable: false,
        },
      )
    }
  }
  return undefined
}

async function failOwnedOrderFillReconciliation({
  context,
  order,
  error,
  category = "ACCOUNTING_INTEGRITY",
  stage = "RS_ACTIVE_ORDER_FILL_RECONCILIATION",
  retryable = false,
} = {}) {
  const failure = error?.recoveryFailure ?? {
    category,
    stage,
    retryable,
  }
  await context.pause({
    symbol: order.market.symbol,
    reason: "REST_ACTIVE_ORDER_FILL_RECONCILIATION_FAILED",
    error,
  })
  return failureResult({
    error,
    category: failure.category,
    stage: failure.stage,
    retryable: failure.retryable,
  })
}

async function collectActiveOwnedOrderSnapshotCollection({ context, order, currentOrder } = {}) {
  try {
    const collection = await context.collectOwnedOrderSnapshots({
      ownedOrders: [currentOrder],
    })
    return { collection }
  } catch (error) {
    return {
      result: await failOwnedOrderFillReconciliation({
        context,
        order,
        error,
        category: error.recoveryFailure?.category ?? "ACCOUNTING_INTEGRITY",
        stage: error.recoveryFailure?.stage ?? "RS_ACTIVE_ORDER_SNAPSHOT_COLLECTION",
        retryable: error.recoveryFailure?.retryable ?? false,
      }),
    }
  }
}

async function validateCollectedActiveOwnedOrderSnapshot({
  context,
  order,
  currentOrder,
  snapshot,
} = {}) {
  try {
    validateOwnedOrderSnapshotParity({
      context,
      snapshots: [snapshot],
      requestedSymbols: new Set([currentOrder.market.symbol]),
      requestedClientOrderIds: new Set([currentOrder.clientOrderId]),
    })
    return undefined
  } catch (error) {
    return {
      result: await failOwnedOrderFillReconciliation({
        context,
        order,
        error,
        category: error.recoveryFailure?.category ?? "ACCOUNTING_INTEGRITY",
        stage: error.recoveryFailure?.stage ?? "RS_ACTIVE_ORDER_SNAPSHOT_PARITY",
        retryable: error.recoveryFailure?.retryable ?? false,
      }),
    }
  }
}

async function collectOwnedOrderFillSnapshot({ context, order, currentOrder } = {}) {
  const collectionResult = await collectActiveOwnedOrderSnapshotCollection({
    context,
    order,
    currentOrder,
  })
  if (collectionResult.result) {
    return collectionResult
  }
  const snapshots = Array.isArray(collectionResult.collection?.snapshots)
    ? collectionResult.collection.snapshots
    : []
  const snapshot = snapshots.find(({ ownedOrder }) =>
    ownedOrder.clientOrderId === currentOrder.clientOrderId)
  if (!snapshot) {
    return {
      result: await failOwnedOrderFillReconciliation({
        context,
        order,
        error: recoveryFailureError(
          new Error("Owned-order snapshot collection omitted the requested Recovery Seller order"),
          "ACCOUNTING_INTEGRITY",
          "RS_ACTIVE_ORDER_SNAPSHOT_MISSING",
          false,
        ),
      }),
    }
  }
  const parityResult = await validateCollectedActiveOwnedOrderSnapshot({
    context,
    order,
    currentOrder,
    snapshot,
  })
  if (parityResult) {
    return parityResult
  }
  return { snapshot }
}

async function applyActiveOwnedOrderFillSnapshotAndCommit({
  context,
  order,
  currentOrder,
  snapshot,
} = {}) {
  const fillResult = await applyOwnedOrderSnapshotFills({
    context,
    ownedOrder: currentOrder,
    currentOrder,
    fills: snapshot.fills,
  })
  if (fillResult) {
    return fillResult
  }
  try {
    const update = context.state.registry.applyUpdate({
      order: snapshot.historyOrder,
    })
    context.state.registry = update.registry
  } catch (error) {
    return failOwnedOrderFillReconciliation({
      context,
      order,
      error: recoveryFailureError(
        error,
        "OWNERSHIP_INTEGRITY",
        "RS_ACTIVE_ORDER_REGISTRY_UPDATE",
        false,
      ),
    })
  }
  return toResult({
    data: {
      order: context.state.registry.getOrder({
        clientOrderId: currentOrder.clientOrderId,
      }),
      reconciledFills: snapshot.fills.length,
    },
  })
}

async function applyActiveOwnedOrderFillSnapshot({
  context,
  order,
  currentOrder,
  snapshot,
} = {}) {
  const historyStatus = snapshot.historyOrder.status
  if (["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(historyStatus)) {
    return toResult({
      data: {
        order: snapshot.historyOrder,
        terminal: true,
      },
    })
  }
  if (!["OPEN", "PARTIALLY_FILLED"].includes(historyStatus)) {
    return failOwnedOrderFillReconciliation({
      context,
      order,
      error: recoveryFailureError(
        new Error("Canonical owned-order history did not resolve to an active or terminal order state"),
        "ACCOUNTING_INTEGRITY",
        "RS_ACTIVE_ORDER_STATUS_UNAVAILABLE",
        false,
      ),
    })
  }
  return applyActiveOwnedOrderFillSnapshotAndCommit({
    context,
    order,
    currentOrder,
    snapshot,
  })
}

/**
 * Reconcile one registered active order against complete canonical order and fill history.
 *
 * @param {object} options
 * @param {object} options.context - Shared registry, broker, Journal and pause ports.
 * @param {object} options.order - Registered owned order whose active coverage is being verified.
 * @returns {Promise<object>} Reconciliation result; failures preserve a stable stage and pause the affected market.
 */
export async function reconcileOwnedOrderFills({ context, order } = {}) {
  const currentOrder = context.state.registry.getOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (!currentOrder?.brokerOrderId) {
    return failOwnedOrderFillReconciliation({
      context,
      order,
      error: recoveryFailureError(
        new Error("Owned order requires a brokerOrderId before fill reconciliation"),
        "OWNERSHIP_INTEGRITY",
        "RS_ACTIVE_ORDER_BROKER_ID_MISSING",
        false,
      ),
    })
  }
  const snapshotResult = await collectOwnedOrderFillSnapshot({
    context,
    order,
    currentOrder,
  })
  if (snapshotResult.result) {
    return snapshotResult.result
  }
  return applyActiveOwnedOrderFillSnapshot({
    context,
    order,
    currentOrder,
    snapshot: snapshotResult.snapshot,
  })
}

async function applyOwnedOrderSnapshotState({ context, ownedOrder, historyOrder, recoveryMode }) {
  const processedOrder = await context.processUserDataEventTransition({
    event: { executedOrder: historyOrder },
    recoveryMode,
    terminalFillsReconciled: true,
  })
  if (processedOrder.ok) {
    return undefined
  }
  const error = processedOrder.errors?.[0] ?? new Error("Recovered order state could not be applied")
  await context.pause({
    symbol: ownedOrder.market.symbol,
    reason: "REST_ORDER_RECONCILIATION_FAILED",
    error,
  })
  return withFailure(
    toResult({ errors: processedOrder.errors ?? [error] }),
    processedOrder.failure ?? {
      category: "ACCOUNTING_INTEGRITY",
      stage: "REST_ORDER_STATE_APPLICATION",
      retryable: false,
    },
  )
}

async function applyOwnedOrderSnapshotTransition({ context, snapshot, recoveryMode }) {
  const { ownedOrder, historyOrder, fills } = snapshot
  context.affectedSymbol = ownedOrder.market.symbol
  const currentOrder = context.state.registry.getOrder({
    clientOrderId: ownedOrder.clientOrderId,
  })
  if (!currentOrder) {
    throw recoveryFailureError(
      new Error(`Owned order disappeared before REST fill accounting: ${  ownedOrder.brokerOrderId}`),
      "OWNERSHIP_INTEGRITY",
      "REST_FILL_ORDER_OWNERSHIP",
      false,
    )
  }
  const fillResult = await applyOwnedOrderSnapshotFills({
    context,
    ownedOrder,
    currentOrder,
    fills,
  })
  if (fillResult) {
    return fillResult
  }
  return applyOwnedOrderSnapshotState({
    context,
    ownedOrder,
    historyOrder,
    recoveryMode,
  })
}

async function applyOwnedOrderSnapshotTransitions({ context, snapshots, recoveryMode }) {
  for (const snapshot of snapshots) {
    const result = await applyOwnedOrderSnapshotTransition({
      context,
      snapshot,
      recoveryMode,
    })
    if (result) {
      return result
    }
  }
  return undefined
}


/**
 * Apply validated canonical owned-order snapshots and reconcile their lifecycle state.
 *
 * @param {object} options
 * @param {object} options.context - Shared registry and reconciliation ports.
 * @param {Array<object>} options.snapshots - Canonical broker snapshots already validated for identity and parity.
 * @param {Array<string>} [options.symbols] - Optional market scope.
 * @param {boolean} [options.recoveryMode] - Whether the snapshot is part of startup recovery.
 * @param {Set<string>|null} [options.requestedSymbols] - Explicitly requested market scope, when present.
 * @returns {Promise<object>} Result describing applied, deferred, or failed reconciliation.
 */
export async function applyOwnedOrderSnapshots({
  context,
  snapshots,
  symbols,
  recoveryMode,
  requestedSymbols = null,
  requestedClientOrderIds = null,
  initialRegistryClientOrderIds = null,
}) {
  const [firstSymbol] = symbols
  context.affectedSymbol = firstSymbol
  try {
    validateOwnedOrderSnapshotParity({
      context,
      snapshots,
      requestedSymbols,
      requestedClientOrderIds,
      initialRegistryClientOrderIds,
    })
    const result = await applyOwnedOrderSnapshotTransitions({
      context,
      snapshots,
      recoveryMode,
    })
    if (result) {
      return result
    }
    return toResult({
      data: {
        reconciled: snapshots.length,
        symbols,
      },
    })
  } catch (error) {
    await context.pause({
      symbol: context.affectedSymbol,
      reason: "REST_STREAM_RECONCILIATION_FAILED",
      error,
    })
    return failureResult({
      error,
      category: error?.recoveryFailure?.category ?? "ACCOUNTING_INTEGRITY",
      stage: error?.recoveryFailure?.stage ?? "UNCLASSIFIED_REST_STREAM_PARITY",
      retryable: error?.recoveryFailure?.retryable ?? false,
    })
  }
}

function readAcknowledgedPendingOrder({ lookupResult }) {
  if (lookupResult?.ok !== false && lookupResult?.ok !== true) {
    throw recoveryFailureError(
      new Error("Canonical order lookup response is missing an explicit success flag"),
      "ACCOUNTING_INTEGRITY",
      "PENDING_ORDER_LOOKUP_RESPONSE",
      false,
    )
  }
  if (lookupResult.ok === false) {
    throw recoveryFailureError(
      lookupResult.errors?.[0] ?? new Error("Unable to resolve order by clientOrderId"),
      "REST_RECONCILIATION",
      "PENDING_ORDER_LOOKUP",
      true,
    )
  }
  const acknowledgedOrder = lookupResult.data
  if (!(acknowledgedOrder instanceof CanonicalOrder)) {
    throw recoveryFailureError(
      new Error("Canonical order lookup did not return a CanonicalOrder"),
      "ACCOUNTING_INTEGRITY",
      "PENDING_ORDER_LOOKUP_SHAPE",
      false,
    )
  }
  if (typeof acknowledgedOrder.brokerOrderId !== "string" || !acknowledgedOrder.brokerOrderId.trim()) {
    throw recoveryFailureError(
      new Error("Canonical order lookup returned an order without a brokerOrderId"),
      "ACCOUNTING_INTEGRITY",
      "PENDING_ORDER_LOOKUP_SHAPE",
      false,
    )
  }
  return acknowledgedOrder
}

function validatePendingOrderIdentity({ pendingOrder, acknowledgedOrder }) {
  const identityMatches = acknowledgedOrder.clientOrderId === pendingOrder.clientOrderId &&
    acknowledgedOrder.market?.id === pendingOrder.market.id &&
    acknowledgedOrder.market?.symbol === pendingOrder.market.symbol &&
    acknowledgedOrder.side === pendingOrder.side &&
    acknowledgedOrder.type === pendingOrder.type
  if (!identityMatches) {
    throw recoveryFailureError(
      new Error("Canonical order lookup returned an order that does not match the pending order identity"),
      "OWNERSHIP_INTEGRITY",
      "PENDING_ORDER_LOOKUP_IDENTITY",
      false,
    )
  }
}

function validatePendingOrderImmutableFacts({ pendingOrder, acknowledgedOrder }) {
  const quantityMatches = compareDecimal({
    left: acknowledgedOrder.originalQuantity.amount,
    right: pendingOrder.originalQuantity.amount,
  }) === 0
  const limitPriceMatches = acknowledgedOrder.limitPrice === undefined
    ? pendingOrder.limitPrice === undefined
    : pendingOrder.limitPrice !== undefined &&
      compareDecimal({
        left: acknowledgedOrder.limitPrice.amount,
        right: pendingOrder.limitPrice.amount,
      }) === 0
  if (!quantityMatches || !limitPriceMatches) {
    throw recoveryFailureError(
      new Error("Canonical order lookup returned immutable order facts that conflict with the pending submission"),
      "ACCOUNTING_INTEGRITY",
      "PENDING_ORDER_LOOKUP_PARITY",
      false,
    )
  }
}

function validatePendingOrderLookup({ pendingOrder, lookupResult }) {
  const acknowledgedOrder = readAcknowledgedPendingOrder({
    lookupResult,
  })
  validatePendingOrderIdentity({
    pendingOrder,
    acknowledgedOrder,
  })
  validatePendingOrderImmutableFacts({
    pendingOrder,
    acknowledgedOrder,
  })
  return acknowledgedOrder
}

async function lookupPendingOwnedOrder({ broker, pendingOrder }) {
  let lookupResult
  try {
    lookupResult = await broker.getCanonicalOrder({
      symbol: pendingOrder.market.symbol,
      clientOrderId: pendingOrder.clientOrderId,
    })
  } catch (error) {
    throw recoveryFailureError(
      error,
      "ACCOUNTING_INTEGRITY",
      "PENDING_ORDER_LOOKUP_EXCEPTION",
      false,
    )
  }
  return validatePendingOrderLookup({
    pendingOrder,
    lookupResult,
  })
}

async function attachPendingOwnedOrder({ context, pendingOrder, acknowledgedOrder }) {
  const attachmentResult = await context.runTransition({
    task: async () => {
      const currentOrder = context.state.registry.getOrder({
        clientOrderId: pendingOrder.clientOrderId,
      })
      if (!currentOrder) {
        throw recoveryFailureError(
          new Error("Pending order disappeared before clientOrderId reconciliation"),
          "OWNERSHIP_INTEGRITY",
          "PENDING_ORDER_ATTACHMENT",
          false,
        )
      }
      if (currentOrder.brokerOrderId !== undefined) {
        if (currentOrder.brokerOrderId !== acknowledgedOrder.brokerOrderId) {
          throw recoveryFailureError(
            new Error("Client-order-ID lookup conflicts with the brokerOrderId already attached to the order"),
            "OWNERSHIP_INTEGRITY",
            "PENDING_ORDER_ATTACHMENT",
            false,
          )
        }
        return toResult({
          data: {
            order: currentOrder,
          },
        })
      }
      const attached = context.state.registry.attachAcknowledgedBrokerOrderId({
        order: acknowledgedOrder,
      })
      context.state.registry = attached.registry
      return toResult({
        data: {
          order: context.state.registry.getOrder({
            clientOrderId: pendingOrder.clientOrderId,
          }),
        },
      })
    },
  })
  if (!attachmentResult?.ok) {
    throw recoveryFailureError(
      attachmentResult?.errors?.[0] ?? new Error("Unable to attach the resolved brokerOrderId"),
      "OWNERSHIP_INTEGRITY",
      "PENDING_ORDER_ATTACHMENT",
      false,
    )
  }
}

async function reconcilePendingOwnedOrders({ context, pendingOrders }) {
  for (const pendingOrder of pendingOrders) {
    try {
      const acknowledgedOrder = await lookupPendingOwnedOrder({
        broker: context.broker,
        pendingOrder,
      })
      await attachPendingOwnedOrder({
        context,
        pendingOrder,
        acknowledgedOrder,
      })
    } catch (error) {
      return context.runTransition({
        task: async () => {
          await context.pause({
            symbol: pendingOrder.market.symbol,
            reason: "RECONCILIATION_PENDING_ORDER_OUTCOME",
            error,
          })
          const failure = error?.recoveryFailure ?? {
            category: "ACCOUNTING_INTEGRITY",
            stage: "UNCLASSIFIED_PENDING_ORDER_RECONCILIATION",
            retryable: false,
          }
          return failureResult({
            error,
            ...failure,
          })
        },
      })
    }
  }
  return undefined
}

async function collectAndApplyOwnedOrderSnapshots({
  context,
  ownedOrders,
  symbols,
  recoveryMode,
  beforeApply,
  requestedSymbols,
  requestedClientOrderIds,
  initialRegistryClientOrderIds,
}) {
  let snapshots
  try {
    snapshots = await context.collectOwnedOrderSnapshots({
      ownedOrders,
    })
    if (typeof beforeApply === "function") {
      await beforeApply()
    }
  } catch (error) {
    return context.runTransition({
      task: async () => {
        await context.pause({
          symbol: error.reconciliationSymbol ?? symbols[0],
          reason: "REST_STREAM_RECONCILIATION_FAILED",
          error,
        })
        return failureResult({
          error,
          category: error.recoveryFailure?.category ?? "ACCOUNTING_INTEGRITY",
          stage: error.recoveryFailure?.stage ?? "UNCLASSIFIED_OWNED_ORDER_RECONCILIATION",
          retryable: error.recoveryFailure?.retryable ?? false,
        })
      },
    })
  }
  return context.runTransition({
    task: () => context.applyOwnedOrderSnapshotsTransition({
      ...snapshots,
      recoveryMode,
      requestedSymbols,
      requestedClientOrderIds,
      initialRegistryClientOrderIds,
    }),
  })
}

const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "EXPIRED", "REJECTED"])

function matchesRequestedReconciliationMarket({
  state,
  order,
  requestedSymbols,
  strategyId,
  activeOnly = false,
} = {}) {
  const matchesMarket = requestedSymbols === null ||
    requestedSymbols.has(order.market.symbol)
  if (!matchesMarket || (activeOnly && TERMINAL_ORDER_STATUSES.has(order.status))) {
    return false
  }
  if (!strategyId) {
    return true
  }
  const ownership = state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return ownership?.strategyId === strategyId
}

function getRequestedOwnedOrders({
  context,
  requestedSymbols,
  strategyId,
  activeOnly,
} = {}) {
  return context.state.registry.orders.filter((order) =>
    matchesRequestedReconciliationMarket({
      state: context.state,
      order,
      requestedSymbols,
      strategyId,
      activeOnly,
    }))
}

async function reconcileRequestedPendingOrders({ context, ownedOrders } = {}) {
  const pendingOrders = ownedOrders.filter((order) => !order.brokerOrderId)
  return reconcilePendingOwnedOrders({
    context,
    pendingOrders,
  })
}

function reconcileCollectedOwnedOrderSnapshots({
  context,
  ownedOrders,
  requestedSymbols,
  recoveryMode,
  beforeApply,
  initialRegistryClientOrderIds,
} = {}) {
  const symbols = [...new Set(ownedOrders.map((order) => order.market.symbol))]
  if (ownedOrders.length === 0) {
    return toResult({
      data: {
        reconciled: 0,
        symbols: [],
      },
    })
  }
  return collectAndApplyOwnedOrderSnapshots({
    context,
    ownedOrders,
    symbols,
    requestedSymbols,
    requestedClientOrderIds: new Set(ownedOrders.map((order) => order.clientOrderId)),
    initialRegistryClientOrderIds,
    recoveryMode,
    beforeApply,
  })
}

/**
 * Run the serialized owned-order snapshot reconciliation transition.
 *
 * @param {object} options
 * @param {object} options.context - Shared registry, broker and recovery ports.
 * @param {object} options.options - Requested reconciliation scope and mode.
 * @param {boolean} [options.options.activeOnly=false] - Exclude historical terminal orders from the reconciliation scope.
 * @returns {Promise<object>} The transition result after applying canonical owned-order snapshots.
 */
export async function reconcileOwnedOrdersTransition({ context, options }) {
  let requestedSymbols = null
  if (Array.isArray(options.symbols)) {
    requestedSymbols = new Set(options.symbols)
  } else if (typeof options.symbol === "string") {
    requestedSymbols = new Set([options.symbol])
  }
  const initialOrdersResult = await context.runTransition({
    task: async () => toResult({
      data: {
        ownedOrders: getRequestedOwnedOrders({
          context,
          requestedSymbols,
          strategyId: options.strategyId,
          activeOnly: options.activeOnly === true,
        }),
        initialRegistryClientOrderIds: new Set(
          context.state.registry.orders
            .filter((order) =>
              requestedSymbols === null || requestedSymbols.has(order.market.symbol))
            .map((order) => order.clientOrderId),
        ),
      },
    }),
  })
  if (!initialOrdersResult?.ok) {
    return initialOrdersResult
  }
  const pendingResult = await reconcileRequestedPendingOrders({
    context,
    ownedOrders: initialOrdersResult.data.ownedOrders,
  })
  if (pendingResult) {
    return pendingResult
  }
  const ownedOrdersResult = await context.runTransition({
    task: async () => toResult({
      data: {
        ownedOrders: getRequestedOwnedOrders({
          context,
          requestedSymbols,
          strategyId: options.strategyId,
          activeOnly: options.activeOnly === true,
        }),
      },
    }),
  })
  if (!ownedOrdersResult?.ok) {
    return ownedOrdersResult
  }
  return reconcileCollectedOwnedOrderSnapshots({
    context,
    ownedOrders: ownedOrdersResult.data.ownedOrders,
    requestedSymbols,
    recoveryMode: options.recoveryMode === undefined ? false : options.recoveryMode,
    beforeApply: options.beforeApply,
    initialRegistryClientOrderIds: initialOrdersResult.data.initialRegistryClientOrderIds,
  })
}

/** Coordinate an injected strategy policy, in-process order ownership, and actual fills. */
