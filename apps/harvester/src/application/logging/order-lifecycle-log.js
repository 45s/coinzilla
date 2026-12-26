import { compareDecimal, subtractDecimal } from "@coinzilla/utils"

function getLifecycleDetail({ order, status, executedQuantity, remainingQuantity } = {}) {
  if (status === "PARTIAL_FILL") {
    return `Executed: ${executedQuantity} | Remaining: ${remainingQuantity}`
  }
  if (status === "CANCELLED") {
    return `Executed: ${executedQuantity} | Cancelled: ${remainingQuantity}`
  }
  if ((status === "SUBMITTED" || status === "UNKNOWN") && !order.brokerOrderId) {
    return `Client order ID: ${order.clientOrderId}`
  }
  if (status === "STALE_CANCEL_IGNORED") {
    return `Already ${order.status}`
  }
  if (status === "CANCEL_UNKNOWN") {
    return "Cancellation outcome unknown; reconciliation required"
  }
  if (status === "CANCEL_NOT_SENT") {
    return "Broker cancellation was not sent"
  }
  if (status === "CANCEL_FAILED") {
    return "Cancellation request failed"
  }
  return undefined
}

function validateOrderLifecycleLogInput({ order, status } = {}) {
  if (!order || typeof order !== "object") {
    throw new TypeError("Order lifecycle logging requires a canonical order")
  }
  if (typeof status !== "string" || !status.trim()) {
    throw new TypeError("Order lifecycle logging requires a lifecycle status")
  }
}

function getStrategyOwnershipLogFields({ ownership } = {}) {
  return {
    strategyId: ownership?.strategyId ?? null,
    strategyOwnershipStatus: ownership?.strategyId ? "RESOLVED" : "UNRESOLVED",
  }
}

function getLifecycleDetailFields({ lifecycleDetail } = {}) {
  return lifecycleDetail ? { detail: lifecycleDetail } : {}
}

export function createOrderLifecycleLogData({
  order,
  ownership,
  status,
  detail,
} = {}) {
  validateOrderLifecycleLogInput({
    order,
    status,
  })
  const quantity = order.originalQuantity?.amount ?? "0"
  const executedQuantity = order.executedQuantity?.amount ?? "0"
  const remainingQuantity = subtractDecimal({
    left: quantity,
    right: executedQuantity,
  })
  const automaticDetail = getLifecycleDetail({
    order,
    status,
    executedQuantity,
    remainingQuantity,
  })
  const lifecycleDetail = detail ?? automaticDetail

  return Object.freeze({
    message: "Order lifecycle",
    orderLifecycle: true,
    ...getStrategyOwnershipLogFields({ ownership }),
    lifecycleStatus: status,
    orderStatus: order.status,
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    symbol: order.market?.symbol,
    side: order.side,
    quantity,
    executedQuantity,
    remainingQuantity,
    price: order.limitPrice?.amount,
    ...getLifecycleDetailFields({ lifecycleDetail }),
  })
}

function hasOrderLifecycleChanged({ order, previousOrder } = {}) {
  const previousExecuted = previousOrder.executedQuantity?.amount ?? "0"
  const currentExecuted = order.executedQuantity?.amount ?? "0"
  const executedChanged = compareDecimal({
    left: previousExecuted,
    right: currentExecuted,
  }) !== 0
  const statusChanged = previousOrder.status !== order.status
  const brokerOrderIdChanged = previousOrder.brokerOrderId !== order.brokerOrderId
  return statusChanged || executedChanged || brokerOrderIdChanged
}

function mapOrderStatusToLifecycleStatus(status) {
  switch (status) {
    case "OPEN":
      return "ACCEPTED"
    case "PARTIALLY_FILLED":
      return "PARTIAL_FILL"
    case "FILLED":
      return "FILLED"
    case "CANCELED":
      return "CANCELLED"
    case "REJECTED":
      return "REJECTED"
    case "EXPIRED":
      return "EXPIRED"
    case "UNKNOWN":
      return "UNKNOWN"
    default:
      return undefined
  }
}

export function getOrderLifecycleStatus({ order, previousOrder } = {}) {
  if (!order || typeof order.status !== "string") {
    return undefined
  }
  if (previousOrder && !hasOrderLifecycleChanged({
    order,
    previousOrder,
  })) {
    return undefined
  }
  return mapOrderStatusToLifecycleStatus(order.status)
}

export function logOrderLifecycle({
  logger,
  order,
  ownership,
  status,
  method = "info",
  detail,
} = {}) {
  if (!logger || typeof logger !== "object") {
    return false
  }

  let write
  if (typeof logger[method] === "function") {
    write = logger[method].bind(logger)
  } else if (typeof logger.info === "function") {
    write = logger.info.bind(logger)
  }
  if (!write) {
    return false
  }

  try {
    write(createOrderLifecycleLogData({
      order,
      ownership,
      status,
      detail,
    }))
    return true
  } catch {
    // Diagnostics must never change the outcome of a trading transition.
    return false
  }
}
