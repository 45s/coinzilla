import { normalizeBinanceId } from "../../../adapters/normalize-binance-id.js"
import { BinanceSpotManualOrderSnapshotError } from "../../errors/binance-spot-manual-order-snapshot-error.js"

const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/
const ORDER_STATUS_MAP = Object.freeze({
  NEW: "OPEN",
  PARTIALLY_FILLED: "PARTIALLY_FILLED",
  FILLED: "FILLED",
  CANCELED: "CANCELED",
  REJECTED: "REJECTED",
  EXPIRED: "EXPIRED",
  EXPIRED_IN_MATCH: "EXPIRED",
})
const ORDER_TYPES = Object.freeze(["LIMIT", "LIMIT_MAKER", "MARKET"])
const ORDER_SIDES = Object.freeze(["BUY", "SELL"])
const SELF_TRADE_PREVENTION_MODES = Object.freeze([
  "NONE",
  "EXPIRE_TAKER",
  "EXPIRE_MAKER",
  "EXPIRE_BOTH",
  "DECREMENT",
])

function requireDecimal({ value, field, allowZero = false }) {
  if (typeof value !== "string" || !DECIMAL_PATTERN.test(value)) {
    throw new TypeError(["Binance manual order ", field, " must be an exact decimal string"].join(""))
  }
  const [whole, fraction = ""] = value.split(".")
  const coefficient = BigInt(whole + fraction)
  if (!allowZero && coefficient === 0n) {
    throw new TypeError(["Binance manual order ", field, " must be greater than zero"].join(""))
  }
  return {
    coefficient,
    scale: fraction.length,
  }
}

function subtractExact({ left, right, field }) {
  const scale = Math.max(left.scale, right.scale)
  const leftValue = left.coefficient * (10n ** BigInt(scale - left.scale))
  const rightValue = right.coefficient * (10n ** BigInt(scale - right.scale))
  if (rightValue > leftValue) {
    throw new TypeError(["Binance manual order ", field, " exceeds original quantity"].join(""))
  }
  const difference = leftValue - rightValue
  const digits = difference.toString().padStart(scale + 1, "0")
  if (scale === 0) {
    return digits
  }
  const splitAt = digits.length - scale
  return [digits.slice(0, splitAt), ".", digits.slice(splitAt)].join("")
}

function normalizeOrderStatus(value) {
  if (typeof value !== "string" || !Object.hasOwn(ORDER_STATUS_MAP, value)) {
    throw new TypeError("Binance manual order status is missing or unsupported")
  }
  return ORDER_STATUS_MAP[value]
}

function normalizeExpiry(order) {
  if (order.goodTillDate === undefined || order.goodTillDate === null) {
    return undefined
  }
  if (!Number.isSafeInteger(order.goodTillDate) || order.goodTillDate <= 0) {
    throw new TypeError("Binance manual order goodTillDate must be a positive safe integer")
  }
  return String(order.goodTillDate)
}

function isZeroValue(value) {
  if (value === 0 || value === "0" || value === "" || value === undefined || value === null) {
    return true
  }
  if (typeof value === "string" && DECIMAL_PATTERN.test(value)) {
    return BigInt(value.replace(".", "")) === 0n
  }
  return false
}

function rejectLinkedOrderListSemantics(order) {
  const { orderListId } = order
  if (orderListId !== undefined && orderListId !== null
    && orderListId !== -1 && orderListId !== "-1") {
    throw new TypeError("Binance manual order belongs to a linked order list")
  }
  for (const field of ["listClientOrderId", "listStatusType", "listOrderStatus"]) {
    const value = order[field]
    if (value !== undefined && value !== null && value !== "" && value !== "null") {
      throw new TypeError(["Binance manual order contains linked order-list semantics (", field, ")"].join(""))
    }
  }
}

function rejectUnsupportedContingency(order) {
  const { contingencyType } = order
  if (contingencyType !== undefined && contingencyType !== null
    && contingencyType !== "" && contingencyType !== "NONE") {
    throw new TypeError("Binance manual order contains unsupported contingency semantics")
  }
}

function rejectUnsupportedRouting(order) {
  const { usedSor, workingFloor } = order
  if (usedSor === true || (workingFloor !== undefined && workingFloor !== "EXCHANGE")) {
    throw new TypeError("Binance manual order contains unsupported smart-order-routing semantics")
  }
}

function rejectUnsupportedIceberg(order) {
  const { icebergQty } = order
  if (icebergQty === undefined || icebergQty === null) {
    return
  }
  requireDecimal({
    value: icebergQty,
    field: "icebergQty",
    allowZero: true,
  })
  if (BigInt(icebergQty.replace(".", "")) !== 0n) {
    throw new TypeError("Binance manual order contains unsupported immutable execution semantics (icebergQty)")
  }
}

function rejectUnsupportedAdvancedFields(order) {
  const fields = ["stopPrice", "trailingDelta", "strategyId", "strategyType", "pegPriceType", "pegOffsetValue", "pegOffsetType"]
  for (const field of fields) {
    if (!isZeroValue(order[field])) {
      throw new TypeError(["Binance manual order contains unsupported immutable execution semantics (", field, ")"].join(""))
    }
  }
}

function validateSelfTradePrevention(order) {
  const { selfTradePreventionMode } = order
  if (selfTradePreventionMode !== undefined
    && !SELF_TRADE_PREVENTION_MODES.includes(selfTradePreventionMode)) {
    throw new TypeError("Binance manual order contains an unsupported selfTradePreventionMode")
  }
}

function rejectUnsupportedExecutionSemantics(order) {
  rejectLinkedOrderListSemantics(order)
  rejectUnsupportedContingency(order)
  rejectUnsupportedRouting(order)
  rejectUnsupportedIceberg(order)
  rejectUnsupportedAdvancedFields(order)
  validateSelfTradePrevention(order)
}

function normalizeIdentity({ order, symbol, orderId }) {
  const requestedSymbol = typeof symbol === "string" ? symbol.trim().toUpperCase() : ""
  if (!requestedSymbol) {
    throw new TypeError("Binance manual order lookup requires a symbol")
  }
  if (typeof order.symbol !== "string" || order.symbol.toUpperCase() !== requestedSymbol) {
    throw new Error("Binance manual order response symbol does not match the requested symbol")
  }
  const brokerOrderId = normalizeBinanceId(order.orderId, "manual order ID")
  if (orderId !== undefined && brokerOrderId !== normalizeBinanceId(orderId, "requested order ID")) {
    throw new Error("Binance manual order response ID does not match the requested order ID")
  }
  if (typeof order.clientOrderId !== "string" || !order.clientOrderId.trim()) {
    throw new TypeError("Binance manual order clientOrderId is missing")
  }
  return {
    requestedSymbol,
    brokerOrderId,
  }
}

/**
 * Normalize the complete immutable attributes required to preview and replace a manual Binance Spot order.
 * Missing protocol fields are rejected; the adapter never assumes GTC or derives provider semantics.
 *
 * @param {{order: Record<string, unknown>, symbol: string, orderId?: string|number}} input
 * @returns {Readonly<object>}
 */
function normalizeManualOrder({ order, symbol, orderId }) {
  const { requestedSymbol, brokerOrderId } = normalizeIdentity({
    order,
    symbol,
    orderId,
  })
  const side = typeof order.side === "string" ? order.side.toUpperCase() : ""
  const type = typeof order.type === "string" ? order.type.toUpperCase() : ""
  if (!ORDER_SIDES.includes(side)) {
    throw new TypeError("Binance manual order side is missing or unsupported")
  }
  if (!ORDER_TYPES.includes(type)) {
    throw new TypeError("Binance manual order type is missing or unsupported")
  }
  if (typeof order.timeInForce !== "string" || !order.timeInForce.trim()) {
    throw new TypeError("Binance manual order timeInForce is missing")
  }
  const original = requireDecimal({
    value: order.origQty,
    field: "origQty",
  })
  const executed = requireDecimal({
    value: order.executedQty,
    field: "executedQty",
    allowZero: true,
  })
  const remainingQuantity = subtractExact({
    left: original,
    right: executed,
    field: "executedQty",
  })
  requireDecimal({
    value: order.price,
    field: "price",
  })
  rejectUnsupportedExecutionSemantics(order)
  const expiryTime = normalizeExpiry(order)
  const executionPolicy = order.selfTradePreventionMode === undefined
    ? undefined
    : Object.freeze({
      selfTradePreventionMode: order.selfTradePreventionMode,
    })
  return Object.freeze({
    brokerOrderId,
    clientOrderId: order.clientOrderId,
    symbol: requestedSymbol,
    side,
    type,
    status: normalizeOrderStatus(order.status),
    originalQuantity: order.origQty,
    executedQuantity: order.executedQty,
    remainingQuantity,
    limitPrice: order.price,
    timeInForce: order.timeInForce,
    ...(expiryTime === undefined ? {} : { expiryTime }),
    ...(executionPolicy === undefined ? {} : { executionPolicy }),
  })
}

/**
 * Normalize the complete immutable attributes required to preview and replace a manual Binance Spot order.
 * Missing protocol fields are rejected; the adapter never assumes GTC or derives provider semantics.
 *
 * @param {{order: Record<string, unknown>, symbol: string, orderId?: string|number}} input
 * @returns {Readonly<object>}
 */
export function adaptBinanceManualOrder({ order, symbol, orderId } = {}) {
  try {
    if (!order || typeof order !== "object" || Array.isArray(order)) {
      throw new TypeError("Binance manual order response must be an object")
    }
    return normalizeManualOrder({
      order,
      symbol,
      orderId,
    })
  } catch (cause) {
    if (cause instanceof BinanceSpotManualOrderSnapshotError) {
      throw cause
    }
    throw new BinanceSpotManualOrderSnapshotError({
      symbol,
      orderId,
      cause,
    })
  }
}
