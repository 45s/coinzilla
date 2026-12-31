import { assertDecimalString,
 compareDecimal } from "@coinzilla/utils"
import { GridStats } from "../domain/stats.js"
import { resolveGridOrderLevel } from "../domain/calculations.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"

export function createGridRuntimeState(options = {}) {
  const {
    settings,
    submitLimitOrder,
    cancelOwnedOrders,
    isTradingReady,
    now = Date.now,
    wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve,
    milliseconds)),
    logger = {
      info() {},
      warn() {},
      error() {},
    },
  } = options
  if (!(settings?.levelsInfo instanceof Map)) {
    throw new TypeError("Grid settings are required")
  }
  if (typeof submitLimitOrder !== "function") {
    throw new TypeError("An ownership-aware submitLimitOrder port is required")
  }
  if (typeof cancelOwnedOrders !== "function") {
    throw new TypeError("An ownership-aware cancelOwnedOrders port is required")
  }
  if (typeof isTradingReady !== "function") {
    throw new TypeError("An authoritative isTradingReady port is required")
  }
  return {
    settings,
    submitLimitOrder,
    cancelOwnedOrders,
    isTradingReady,
    now,
    wait,
    logger,
    levelsInfo: settings.levelsInfo,
    processing: new Set(),
    inFlightSubmissions: new Set(),
    accumulatedFills: new Map(),
    seenFillIds: new Map(),
    pendingFilledOrders: new Map(),
    pendingFillReconciliation: new Set(),
    pendingFillIdsByOrder: new Map(),
    stats: new GridStats({ now }),
    currentPrice: undefined,
    running: false,
    stopped: false,
    stopping: false,
    submissionUnresolved: false,
    unresolvedSubmissionOrder: undefined,
    startPromise: undefined,
  }
}

function createRestoredGridOrder({
  context,
  order,
}) {
  const price = order.price?.amount ?? order.price
  const quantity = order.quantity?.amount ?? order.quantity
  const id = order.brokerOrderId ?? order.id ?? order.clientOrderId
  const level = resolveGridOrderLevel({
    levelsInfo: context.levelsInfo,
    side: order.side,
    price,
  })
  let validFinancialValues
  try {
    assertDecimalString({
      value: price,
      field: "price",
    })
    assertDecimalString({
      value: quantity,
      field: "quantity",
    })
    validFinancialValues = compareDecimal({
      left: price,
      right: "0",
    }) > 0 &&
      compareDecimal({
        left: quantity,
        right: "0",
      }) > 0
  } catch {
    validFinancialValues = false
  }
  if (!level || !id || !["BUY", "SELL"].includes(order.side) || !validFinancialValues) {
    throw createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.RESTORED_ORDER_MISMATCH,
      message: "A restored Grid order does not match the configured grid levels or identity",
      context: { symbol: context.settings.symbol },
    })
  }
  if (!order.brokerOrderId) {
    context.submissionUnresolved = true
    context.unresolvedSubmissionOrder = {
      side: order.side,
      price,
      clientOrderId: order.clientOrderId,
    }
  }
  return {
    settingsId: context.settings.settingsId,
    type: order.type ?? "LIMIT",
    side: order.side,
    symbol: context.settings.symbol,
    quantity,
    price,
    id,
    clientOrderId: order.clientOrderId,
  }
}

function isDuplicateRestoredOrder({
      level,
      order,
    }) {
  return level.orders.some((item) =>
    String(item.id) === String(order.id) ||
    (order.clientOrderId && item.clientOrderId === order.clientOrderId))
}

export function restoreGridRuntimeOrders({
  context,
  orders,
} = {}) {
  if (!Array.isArray(orders)) {
    throw new TypeError("Restored Grid orders must be an array")
  }
  for (const sourceOrder of orders) {
    const order = createRestoredGridOrder({
      context,
      order: sourceOrder,
    })
    const level = resolveGridOrderLevel({
      levelsInfo: context.levelsInfo,
      side: order.side,
      price: order.price,
    })
    if (!isDuplicateRestoredOrder({
      level,
      order,
    })) {
      level.orders.push(order)
    }
  }
  return { restoredOrders: orders.length }
}