import { CanonicalOrder } from "@coinzilla/entities"
import { requireNumericCursor, validatePage } from "./helpers/validate-input.js"
import {
  createOrderIdentityKey,
  mapCanonicalOrder,
  validateCanonicalOrderProviderIdentity,
} from "./helpers/map-history-records.js"
import { waitBeforeRequest } from "./wait-before-request.js"
import { createHistoryDiagnostics } from "./helpers/create-history-diagnostics.js"

const RECONCILIATION_VERSION = 1

function validateCanonicalOrder({ order, symbol, lastOrderId, state, providerIdentity }) {
  if (!(order instanceof CanonicalOrder) || order.market.symbol !== symbol || order.market.venue !== "binance") {
    throw new TypeError(`Binance order history returned a non-canonical or wrong-market order for ${symbol}`)
  }
  validateCanonicalOrderProviderIdentity({
    order,
    providerIdentity,
    symbol,
  })
  const orderId = requireNumericCursor({
    value: order.brokerOrderId,
    field: "order ID",
    symbol,
  })
  if (orderId <= lastOrderId) {
    throw new Error(`Binance order history cursor is not strictly increasing for ${symbol}`)
  }
  const key = createOrderIdentityKey({
    order,
  })
  if (state.orderIds.has(key)) {
    throw new Error(`Binance order history contains duplicate order identity ${key}`)
  }
  state.orderIds.add(key)
  state.ordersByBrokerId.set(key, order.clientOrderId)
  return orderId
}

function getSafeOrderConflictDetails(error) {
  const context = error?.context ?? {}
  const details = {}
  for (const key of [
    "field",
    "marketId",
    "existingBrokerOrderId",
    "incomingBrokerOrderId",
    "existingValue",
    "incomingValue",
    "existingSource",
    "incomingSource",
    "reconciliationDecision",
    "recoverable",
  ]) {
    const value = context[key]
    if (
      (typeof value === "string" && value.length <= 128) ||
      (typeof value === "number" && Number.isFinite(value)) ||
      typeof value === "boolean"
    ) {
      details[key] = value
    }
  }
  if (error?.code === "HARVESTER_ORDER_HISTORY_IDENTITY_CONFLICT") {
    details.coverageIncomplete = true
  }
  return Object.freeze(details)
}

async function persistCanonicalOrder({ order, repositories, providerIdentity, environment, observedAt, state }) {
  const record = mapCanonicalOrder({
    order,
    providerIdentity,
    environment,
    observedAt,
  })
  if (record === null) {
    return
  }
  try {
    await repositories.orderRepository.upsertHistorical(record)
  } catch (error) {
    state.currentConflictDetails = getSafeOrderConflictDetails(error)
    throw error
  }
  state.ordersPersisted += 1
  state.lastPersistedOrderId = order.brokerOrderId
  state.lastPersistedOrderMarket = order.market.symbol
  return record
}

async function resolveStoredOrderAnchor({ repositories, providerIdentity, environment, symbol, cursor }) {
  const storedOrderId = cursor.lastOrderId === null || cursor.lastOrderId === undefined
    ? null
    : requireNumericCursor({
        value: cursor.lastOrderId,
        field: "stored order ID",
        symbol,
      })
  if (storedOrderId === null) {
    return {
      orderId: 0,
      lastOrderId: -1,
      anchorOrderId: null,
      lastTradeId: null,
      lastExecutedAt: null,
      fullRebuild: true,
    }
  }
  if (storedOrderId >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError(`Stored Binance order history cursor cannot advance for ${symbol}`)
  }
  const oldestPendingOrderId = await repositories.orderRepository.getOldestPendingOrderId({
    providerIdentity,
    environment,
    symbol,
  })
  const pendingOrderId = oldestPendingOrderId === null
    ? storedOrderId
    : requireNumericCursor({
        value: oldestPendingOrderId,
        field: "pending order ID",
        symbol,
      })
  const anchorOrderId = Math.min(storedOrderId, pendingOrderId)
  return {
    orderId: anchorOrderId,
    lastOrderId: anchorOrderId - 1,
    anchorOrderId: String(anchorOrderId),
  }
}

async function resolveOrderHistoryCursor({ repositories, providerIdentity, environment, symbol, state, now }) {
  state.currentHistoryType = "orders"
  state.currentOperation = "ORDER_CURSOR_READ"
  state.currentPageCursor = null
  state.currentRecordIndex = null
  state.currentBrokerOrderId = null
  state.currentClientOrderId = null
  state.currentTradeId = null
  const cursor = await repositories.cursorRepository.get({
    providerIdentity,
    environment,
    symbol,
  })
  if (!Number.isSafeInteger(cursor.reconciliationVersion) || cursor.reconciliationVersion < RECONCILIATION_VERSION) {
    await repositories.cursorRepository.beginHistoryReconciliation({
      providerIdentity,
      environment,
      symbol,
      updatedAt: new Date(now()).toISOString(),
    })
    return {
      orderId: 0,
      lastOrderId: -1,
      anchorOrderId: null,
    }
  }
  return resolveStoredOrderAnchor({
    repositories,
    providerIdentity,
    environment,
    symbol,
    cursor,
  })
}

async function requestOrderPage({ broker, symbol, orderId, limit, requestDelayMs, sleep, state }) {
  state.currentHistoryType = "orders"
  state.currentOperation = "ORDER_PAGE_FETCH"
  state.currentPageCursor = String(orderId)
  state.currentRecordIndex = null
  state.currentBrokerOrderId = null
  state.currentClientOrderId = null
  state.currentTradeId = null
  await waitBeforeRequest({
    state,
    requestDelayMs,
    sleep,
  })
  state.requestCount += 1
  state.orderPagesChecked += 1
  const result = await broker.getCanonicalOrderHistory({
    symbol,
    orderId,
    limit,
    includeFollowingOrders: true,
  })
  return validatePage({
    result,
    symbol,
    limit,
    historyType: "order",
  })
}

function validateOrderPage({ page, symbol, lastOrderId, state, providerIdentity }) {
  state.currentOperation = "ORDER_PAGE_VALIDATE"
  state.ordersObserved += page.length
  let nextOrderId = lastOrderId
  const orders = []
  for (const [index, order] of page.entries()) {
    state.currentRecordIndex = index + 1
    state.currentBrokerOrderId = typeof order?.brokerOrderId === "string" ? order.brokerOrderId : null
    state.currentClientOrderId = typeof order?.clientOrderId === "string" ? order.clientOrderId : null
    state.currentTradeId = null
    nextOrderId = validateCanonicalOrder({
      order,
      symbol,
      lastOrderId: nextOrderId,
      state,
      providerIdentity,
    })
    orders.push(order)
  }
  return {
    orders,
    lastOrderId: nextOrderId,
  }
}

async function persistOrderPage({
  orders,
  repositories,
  providerIdentity,
  environment,
  now,
  state,
  broker,
  symbol,
  limit,
  requestDelayMs,
  sleep,
  orderPageCursor,
}) {
  for (const [index, order] of orders.entries()) {
    state.currentHistoryType = "orders"
    state.currentOperation = "ORDER_RECORD_PERSIST"
    state.currentPageCursor = orderPageCursor
    state.currentRecordIndex = index + 1
    state.currentBrokerOrderId = order.brokerOrderId
    state.currentClientOrderId = order.clientOrderId
    state.currentTradeId = null
    const persistedOrder = await persistCanonicalOrder({
      order,
      repositories,
      providerIdentity,
      environment,
      observedAt: new Date(now()).toISOString(),
      state,
    })
    await fetchFillHistoryForOrder({
      broker,
      order,
      symbol,
      repositories,
      providerIdentity,
      environment,
      limit,
      requestDelayMs,
      sleep,
      now,
      state,
    })
    if (persistedOrder && typeof repositories.orderRepository.removeReconciledTerminalOrder === "function") {
      await repositories.orderRepository.removeReconciledTerminalOrder({
        record: persistedOrder,
        fillsReconciled: true,
      })
    }
  }
}

async function saveOrderPageCursor({
  page,
  lastOrderId,
  repositories,
  providerIdentity,
  environment,
  symbol,
  now,
  state,
  orderPageCursor,
}) {
  if (page.length === 0) {
    return
  }
  state.currentHistoryType = "orders"
  state.currentOperation = "ORDER_CURSOR_SAVE"
  state.currentPageCursor = orderPageCursor
  await repositories.cursorRepository.saveOrderCursor({
    providerIdentity,
    environment,
    symbol,
    lastOrderId: String(lastOrderId),
    updatedAt: new Date(now()).toISOString(),
  })
}

async function persistAndAdvanceOrderPage({
  page,
  validated,
  repositories,
  providerIdentity,
  environment,
  symbol,
  now,
  state,
  broker,
  limit,
  requestDelayMs,
  sleep,
  orderPageCursor,
}) {
  await persistOrderPage({
    orders: validated.orders,
    repositories,
    providerIdentity,
    environment,
    now,
    state,
    broker,
    symbol,
    limit,
    requestDelayMs,
    sleep,
    orderPageCursor,
  })
  const { lastOrderId } = validated
  state.currentOperation = "ORDER_CURSOR_SAVE"
  state.currentRecordIndex = null
  state.currentBrokerOrderId = null
  state.currentClientOrderId = null
  state.currentTradeId = null
  await saveOrderPageCursor({
    page,
    lastOrderId,
    repositories,
    providerIdentity,
    environment,
    symbol,
    now,
    state,
    orderPageCursor,
  })
  await state.onProgress?.(createHistoryDiagnostics({
    state,
    historyPagesComplete: false,
  }))
  return lastOrderId
}

async function markFullReconciliationComplete({ repositories, providerIdentity, environment, symbol, now, state }) {
  state.currentHistoryType = "orders"
  state.currentOperation = "ORDER_RECONCILIATION_MARK"
  await repositories.cursorRepository.markHistoryReconciled({
    providerIdentity,
    environment,
    symbol,
    version: RECONCILIATION_VERSION,
    updatedAt: new Date(now()).toISOString(),
  })
}

async function requestAndValidateOrderPage({
  broker,
  symbol,
  orderId,
  limit,
  requestDelayMs,
  sleep,
  state,
  lastOrderId,
  providerIdentity,
  anchorOrderId,
  requireAnchor,
}) {
  const page = await requestOrderPage({
    broker,
    symbol,
    orderId,
    limit,
    requestDelayMs,
    sleep,
    state,
  })
  if (requireAnchor) {
    state.currentOperation = "ORDER_ANCHOR_VALIDATE"
    state.currentBrokerOrderId = anchorOrderId
    if (page.length === 0 || String(page[0].brokerOrderId) !== anchorOrderId) {
      throw new Error(`Saved Binance ORDER_ID anchor ${anchorOrderId} was not found in history for ${symbol}; checkpoint was not advanced`)
    }
  }
  return {
    page,
    validated: validateOrderPage({
      page,
      symbol,
      lastOrderId,
      state,
      providerIdentity,
    }),
  }
}

async function reconcileOrderHistoryPage({
  broker,
  symbol,
  repositories,
  providerIdentity,
  environment,
  limit,
  requestDelayMs,
  sleep,
  now,
  state,
  orderId,
  lastOrderId,
  anchorOrderId,
  requireAnchor,
}) {
  const result = await requestAndValidateOrderPage({
    broker,
    symbol,
    orderId,
    limit,
    requestDelayMs,
    sleep,
    state,
    lastOrderId,
    providerIdentity,
    anchorOrderId,
    requireAnchor,
  })
  const nextOrderId = await persistAndAdvanceOrderPage({
    page: result.page,
    validated: result.validated,
    repositories,
    providerIdentity,
    environment,
    symbol,
    now,
    state,
    broker,
    limit,
    requestDelayMs,
    sleep,
    orderPageCursor: String(orderId),
  })
  return {
    pageLength: result.page.length,
    lastOrderId: nextOrderId,
  }
}

async function fetchOrderHistoryForMarket({
  broker,
  symbol,
  repositories,
  providerIdentity,
  environment,
  limit,
  requestDelayMs,
  sleep,
  now,
  state,
}) {
  const cursor = await resolveOrderHistoryCursor({
    repositories,
    providerIdentity,
    environment,
    symbol,
    state,
    now,
  })
  let { orderId, lastOrderId } = cursor
  let requireAnchor = cursor.anchorOrderId !== null
  while (true) {
    const page = await reconcileOrderHistoryPage({
      broker,
      symbol,
      repositories,
      providerIdentity,
      environment,
      limit,
      requestDelayMs,
      sleep,
      now,
      state,
      orderId,
      lastOrderId,
      anchorOrderId: cursor.anchorOrderId,
      requireAnchor,
    })
    requireAnchor = false
    const { lastOrderId: nextOrderId } = page
    lastOrderId = nextOrderId
    if (page.pageLength < limit) {
      await markFullReconciliationComplete({
        repositories,
        providerIdentity,
        environment,
        symbol,
        now,
        state,
      })
      return
    }
    if (lastOrderId >= Number.MAX_SAFE_INTEGER) {
      state.currentOperation = "ORDER_CURSOR_ADVANCE"
      throw new RangeError(`Binance order history cannot advance its cursor for ${symbol}`)
    }
    orderId = lastOrderId + 1
  }
}

export { fetchOrderHistoryForMarket }
