import { calculateMergedLimitOrder } from "../domain/calculate-merged-limit-order.js"

function failure({ code, message, data = undefined } = {}) {
  return {
    ok: false,
    mutationOutcome: "NOT_SENT",
    orderOutcome: "NOT_SENT",
    error: {
      code,
      message,
    },
    ...(data === undefined ? {} : { data }),
  }
}

function isOpen(order) {
  return order?.status === "OPEN" || order?.status === "PARTIALLY_FILLED"
}

function sameOrderKey({ left, right } = {}) {
  return left?.brokerOrderId === right?.brokerOrderId
    && left?.symbol === right?.symbol
    && left?.side === right?.side
}

function sameAccountScope({ left, right } = {}) {
  return left?.providerInstanceId === right?.providerInstanceId
    && left?.accountId === right?.accountId
    && left?.environment === right?.environment
}

function sameOrderIdentity({ left, right } = {}) {
  return sameOrderKey({
    left,
    right,
  }) && sameAccountScope({
    left,
    right,
  })
}

function sameQuantities({ left, right } = {}) {
  return left?.originalQuantity === right?.originalQuantity
    && left?.remainingQuantity === right?.remainingQuantity
    && left?.executedQuantity === right?.executedQuantity
}

function sameExecutionDetails({ left, right } = {}) {
  return sameQuantities({
    left,
    right,
  }) && sameReplacementPolicy({
    left,
    right,
  })
}

function sameReplacementPolicy({ left, right } = {}) {
  return left?.type === right?.type
    && left?.limitPrice === right?.limitPrice
    && left?.timeInForce === right?.timeInForce
    && left?.expiryTime === right?.expiryTime
    && JSON.stringify(left?.executionPolicy ?? null)
      === JSON.stringify(right?.executionPolicy ?? null)
}

async function readOrders({ port, sourceOrderIds } = {}) {
  try {
    const result = await port.readOrders({ sourceOrderIds })
    if (result?.ok === true && Array.isArray(result.data)) {
      return result
    }
  } catch {
    // A failed authoritative read must never be treated as an empty snapshot.
  }
  return failure({
    code: "TRADING_CONSOLE_MERGE_PREFLIGHT_FAILED",
    message: "The broker could not verify the selected orders before cancellation.",
  })
}

function verifySelectedOrders({ orders, currentOrders } = {}) {
  const currentById = new Map(currentOrders.map(order => [order.brokerOrderId, order]))
  const verified = orders.every(order => {
    const current = currentById.get(order.brokerOrderId)
    return current
      && sameOrderIdentity({
        left: order,
        right: current,
      })
      && isOpen(current)
      && sameExecutionDetails({
        left: order,
        right: current,
      })
  })
  return verified && currentById.size === orders.length
}

async function preflightOrders({ port, orders, sourceOrderIds } = {}) {
  const initial = await readOrders({
      port,
      sourceOrderIds,
    })
  if (initial?.ok !== true) {
    return initial
  }
  if (!verifySelectedOrders({
    orders,
    currentOrders: initial.data,
  })) {
    return failure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED",
      message: "At least one selected order changed or is no longer open. Refresh and select again.",
    })
  }
  return {
    ok: true,
    data: initial.data,
  }
}

function cancellationFailure({ code, message, cancelled, source, field } = {}) {
  return failure({
    code,
    message,
    data: {
      cancelledOrderIds: cancelled.map(order => order.brokerOrderId),
      [field]: source.brokerOrderId,
    },
  })
}

async function readCancellationSnapshot({ port, source, cancelled } = {}) {
  let result
  try {
    result = await port.readOrders({
      sourceOrderIds: [source.brokerOrderId],
    })
  } catch {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED",
      message: "Cancellation could not be verified. No replacement was submitted.",
      cancelled,
      source,
      field: "unresolvedOrderId",
    })
  }
  if (result?.ok !== true || !Array.isArray(result.data)) {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED",
      message: "Cancellation could not be verified. No replacement was submitted.",
      cancelled,
      source,
      field: "unresolvedOrderId",
    })
  }
  return {
    ok: true,
    data: result.data,
  }
}

function verifyCanceledOrder({ source, observed, cancelled } = {}) {
  if (observed?.status === "FILLED") {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_FILLED_DURING_CANCEL",
      message: "A source order filled during cancellation. Reconcile balances and orders before merging.",
      cancelled,
      source,
      field: "filledOrderId",
    })
  }
  if (!observed || !["CANCELED", "CANCELLED"].includes(observed.status)) {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED",
      message: "The broker did not provide an authoritative canceled source-order snapshot. No replacement was submitted.",
      cancelled,
      source,
      field: "unresolvedOrderId",
    })
  }
  if (!sameOrderIdentity({
    left: source,
    right: observed,
  })) {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED",
      message: "The canceled order identity does not match the selected source order. No replacement was submitted.",
      cancelled,
      source,
      field: "unresolvedOrderId",
    })
  }
  if (!sameQuantities({
    left: source,
    right: observed,
  })) {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_FILLED_DURING_CANCEL",
      message: "A source order partially filled while cancellation was in flight. Reconcile and select again.",
      cancelled,
      source,
      field: "changedOrderId",
    })
  }
  if (!sameReplacementPolicy({
    left: source,
    right: observed,
  })) {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED",
      message: "The canceled order's immutable replacement attributes changed during cancellation.",
      cancelled,
      source,
      field: "unresolvedOrderId",
    })
  }
  return {
    ok: true,
    data: observed,
  }
}

async function verifyCancellation({ port, source, cancelled } = {}) {
  const snapshot = await readCancellationSnapshot({
    port,
    source,
    cancelled,
  })
  if (snapshot?.ok !== true) {
    return snapshot
  }
  const observed = snapshot.data.find(order => order.brokerOrderId === source.brokerOrderId)
  return verifyCanceledOrder({
    source,
    observed,
    cancelled,
  })
}

async function cancelOne({ port, source, cancelled } = {}) {
  let cancellation
  try {
    cancellation = await port.cancelOrder({
      brokerOrderId: source.brokerOrderId,
      symbol: source.symbol,
    })
  } catch {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN",
      message: "A cancellation outcome is unknown. Reconcile open orders before any replacement is submitted.",
      cancelled,
      source,
      field: "unresolvedOrderId",
    })
  }
  if (["OUTCOME_UNKNOWN", "UNKNOWN"].includes(cancellation?.mutationOutcome)) {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN",
      message: "A cancellation outcome is unknown. Reconcile open orders before any replacement is submitted.",
      cancelled,
      source,
      field: "unresolvedOrderId",
    })
  }
  if (cancellation?.ok !== true && cancellation?.mutationOutcome !== "CONFIRMED") {
    return cancellationFailure({
      code: "TRADING_CONSOLE_MERGE_CANCELLATION_REJECTED",
      message: "The broker rejected a cancellation. No replacement was submitted.",
      cancelled,
      source,
      field: "rejectedOrderId",
    })
  }
  const verification = await verifyCancellation({
    port,
    source,
    cancelled,
  })
  if (verification?.ok !== true) {
    return verification
  }
  return {
    ok: true,
  }
}

async function cancelAndVerifyOrders({ port, orders } = {}) {
  const cancelled = []
  for (const source of orders) {
    const result = await cancelOne({
      port,
      source,
      cancelled,
    })
    if (result?.ok !== true) {
      return result
    }
    cancelled.push(source)
  }
  return {
    ok: true,
    data: cancelled,
  }
}

async function submitReplacement({ port, replacement, cancelled } = {}) {
  let submission
  try {
    submission = await port.submitOrder({
      symbol: replacement.symbol,
      side: replacement.side,
      orderType: "LIMIT",
      quantity: replacement.quantity,
      price: replacement.price,
      timeInForce: replacement.timeInForce,
      ...(replacement.expiryTime === undefined ? {} : { expiryTime: replacement.expiryTime }),
      ...(replacement.executionPolicy === undefined ? {} : { executionPolicy: replacement.executionPolicy }),
      sourceOrderIds: replacement.sourceOrderIds,
    })
  } catch {
    return {
      ok: false,
      mutationOutcome: "UNKNOWN",
      orderOutcome: "UNKNOWN",
      error: {
        code: "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN",
        message: "The replacement submission outcome is unknown. Reconcile broker orders before retrying.",
      },
      data: {
        replacement,
        cancelledOrderIds: cancelled.map(order => order.brokerOrderId),
      },
    }
  }
  if (submission?.ok !== true) {
    return {
      ok: false,
      mutationOutcome: submission?.mutationOutcome ?? "UNKNOWN",
      orderOutcome: submission?.orderOutcome ?? "UNKNOWN",
      error: submission?.error ?? {
        code: "TRADING_CONSOLE_MERGE_REPLACEMENT_FAILED",
        message: "Source orders were cancelled but the replacement was not confirmed. Reconcile immediately.",
      },
      data: {
        replacement,
        cancelledOrderIds: cancelled.map(order => order.brokerOrderId),
      },
    }
  }
  return {
    ok: true,
    mutationOutcome: "CONFIRMED",
    orderOutcome: "ACCEPTED",
    data: {
      replacement,
      cancelledOrderIds: cancelled.map(order => order.brokerOrderId),
      replacementOrder: submission.data ?? null,
    },
  }
}

async function executeMerge({ port, calculate, orders, marketRules, preview } = {}) {
  const preflight = await preflightOrders({
    port,
    orders,
    sourceOrderIds: preview.sourceOrderIds,
  })
  if (preflight?.ok !== true) {
    return preflight
  }
  const cancellation = await cancelAndVerifyOrders({
    port,
    orders,
  })
  if (cancellation?.ok !== true) {
    return cancellation
  }
  const replacement = calculate({
    orders: cancellation.data,
    marketRules,
  })
  return submitReplacement({
    port,
    replacement,
    cancelled: cancellation.data,
  })
}

function createPreview({ calculate, orders, marketRules } = {}) {
  try {
    return {
      ok: true,
      data: calculate({
        orders,
        marketRules,
      }),
    }
  } catch (error) {
    return failure({
      code: error?.code ?? "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: error?.message ?? "The selected orders cannot be merged.",
    })
  }
}

/**
 * Exchange-neutral cancel-and-replace orchestration.
 *
 * The injected port owns provider protocols and returns normalized snapshots
 * with exact decimal strings and explicit mutation outcomes.
 */
export function createOrderMerger({ port, calculate = calculateMergedLimitOrder } = {}) {
  if (!port || typeof port.readOrders !== "function"
    || typeof port.cancelOrder !== "function"
    || typeof port.submitOrder !== "function"
    || typeof port.isMutationReady !== "boolean") {
    throw new TypeError("Order merger requires readOrders, cancelOrder and submitOrder port operations")
  }

  let running = false

  return async function mergeOrders({ orders, marketRules, confirmation } = {}) {
    if (running) {
      return failure({
        code: "TRADING_CONSOLE_MERGE_IN_PROGRESS",
        message: "Another merge operation is already running.",
      })
    }
    if (port.isMutationReady !== true) {
      return failure({
        code: "TRADING_CONSOLE_MERGE_MUTATION_NOT_READY",
        message: "Verified private-session reconciliation and explicit order-mutation authorization are required before merging.",
      })
    }
    if (confirmation !== "MERGE SELECTED ORDERS") {
      return failure({
        code: "TRADING_CONSOLE_MERGE_CONFIRMATION_REQUIRED",
        message: "Explicitly confirm the order merge.",
      })
    }
    const preview = createPreview({
      calculate,
      orders,
      marketRules,
    })
    if (preview?.ok !== true) {
      return preview
    }

    running = true
    try {
      return await executeMerge({
        port,
        calculate,
        orders,
        marketRules,
        preview: preview.data,
      })
    } finally {
      running = false
    }
  }
}
