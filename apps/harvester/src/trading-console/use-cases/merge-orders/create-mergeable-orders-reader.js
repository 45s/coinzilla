import { failure, isOpen } from "./merge-orders-helpers.js"

function hasMergeOrderIdentity({ order, symbol, identities }) {
  return typeof order?.brokerOrderId === "string"
    && order.brokerOrderId.trim() !== ""
    && !identities.has(order.brokerOrderId)
    && order.symbol === symbol
    && typeof order.side === "string"
    && order.side.trim() !== ""
}

function hasMergeOrderDetails(order) {
  return order.type === "LIMIT"
    && isOpen(order)
    && typeof order.providerInstanceId === "string"
    && order.providerInstanceId.trim() !== ""
    && typeof order.accountId === "string"
    && order.accountId.trim() !== ""
    && typeof order.environment === "string"
    && order.environment.trim() !== ""
}

function hasMergeOrderAmounts(order) {
  return typeof order.originalQuantity === "string"
    && typeof order.executedQuantity === "string"
    && typeof order.remainingQuantity === "string"
    && typeof order.limitPrice === "string"
    && typeof order.timeInForce === "string"
    && order.timeInForce.trim() !== ""
}

function isValidMergeableOrder({ order, symbol, identities }) {
  const valid = hasMergeOrderIdentity({
    order,
    symbol,
    identities,
  }) && hasMergeOrderDetails(order) && hasMergeOrderAmounts(order)
  if (valid) {
    identities.add(order.brokerOrderId)
  }
  return valid
}

export function createMergeableOrdersReader({ port }) {
  return async function listMergeableOrders({ symbol } = {}) {
    if (typeof symbol !== "string" || symbol.trim() === "") {
      return failure({
        code: "TRADING_CONSOLE_MERGE_MARKET_REQUIRED",
        message: "Select a market before loading mergeable orders.",
      })
    }
    let result
    try {
      result = await port.listMergeableOrders({ symbol })
    } catch {
      result = null
    }
    if (result?.ok !== true || !Array.isArray(result.data)) {
      return failure({
        code: result?.errors?.[0]?.code ?? "TRADING_CONSOLE_MERGE_ORDERS_UNAVAILABLE",
        message: result?.errors?.[0]?.message
          ?? "The broker cannot provide an authoritative mergeable-order snapshot.",
      })
    }
    const identities = new Set()
    const valid = result.data.every(order => isValidMergeableOrder({
      order,
      symbol,
      identities,
    }))
    if (!valid) {
      return failure({
        code: "TRADING_CONSOLE_MERGE_ORDERS_INVALID",
        message: "The broker returned an incomplete or inconsistent normalized mergeable-order snapshot.",
      })
    }
    return {
      ok: true,
      data: result.data,
    }
  }
}
