import { GridStats } from "../domain/grid-stats.js"

export function createGridRuntimeState(options = {}) {
  const {
    settings,
    submitLimitOrder,
    cancelOwnedOrders,
    isTradingReady,
    now = Date.now,
    wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve,
    milliseconds)),
    logger = { info() {},
    warn() {},
    error() {} },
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
    currentPrice: 0,
    running: false,
    stopped: false,
    submissionUnresolved: false,
    startPromise: undefined,
  }
}

export function restoreGridRuntimeOrders({ context, orders } = {}) {
  if (!Array.isArray(orders)) {
    throw new TypeError("Restored Grid orders must be an array")
  }
  for (const order of orders) {
    const price = Number(order.price?.amount ?? order.price)
    const level = context.levelsInfo.get(price)
    const id = order.brokerOrderId ?? order.id ?? order.clientOrderId
    const quantity = Number(order.quantity?.amount ?? order.quantity)
    if (!level || !id || !["BUY", "SELL"].includes(order.side) ||
        !Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("A restored Grid order does not match the configured grid levels or identity")
    }
    const existing = level.orders.find((item) =>
      String(item.id) === String(id) ||
      (order.clientOrderId && item.clientOrderId === order.clientOrderId))
    if (existing) {
      continue
    }
    if (!order.brokerOrderId) {
      context.submissionUnresolved = true
    }
    level.orders.push({
      settingsId: context.settings.settingsId,
      type: order.type ?? "LIMIT",
      side: order.side,
      symbol: context.settings.symbol,
      quantity,
      price,
      id,
      clientOrderId: order.clientOrderId,
    })
  }
  return { restoredOrders: orders.length }
}
