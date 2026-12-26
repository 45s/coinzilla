import { CanonicalOrder } from "@coinzilla/entities"
import { requireNumericCursor, validatePage } from "./helpers/validate-input.js"
import {
  mapCanonicalOrder,
  validateCanonicalOrderProviderIdentity,
} from "./helpers/map-history-records.js"
import { waitBeforeRequest } from "./wait-before-request.js"
import { createHistoryDiagnostics } from "./helpers/create-history-diagnostics.js"

const RECONCILIATION_VERSION = 1

function validateCanonicalOrder({ order, symbol, lastOrderId, providerIdentity }) {
  if (!(order instanceof CanonicalOrder) || order.market.symbol !== symbol) {
    throw new TypeError(`Broker order history returned a non-canonical or wrong-market order for ${symbol}`)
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
    throw new Error(`Broker order history cursor is not strictly increasing for ${symbol}`)
  }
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
    return null
  }
  try {
    await repositories.orderRepository.upsertHistorical(record)
  } catch (error) {
    state.currentConflictDetails = getSafeOrderConflictDetails(error)
    throw error
  }
  state.persistedOrderIdentities ??= new Set()
  const identity = JSON.stringify([
    record.environment,
    record.providerType,
    record.providerInstanceId,
    record.accountId,
    record.market.id,
    record.brokerOrderId,
  ])
  if (!state.persistedOrderIdentities.has(identity)) {
    state.persistedOrderIdentities.add(identity)
    state.ordersPersisted += 1
  }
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
  const oldestPendingOrderId = await repositories.orderRepository.getOldestPendingOrderId({
    providerIdentity,
    environment,
    symbol,
  })
  const pendingOrderId = oldestPendingOrderId === null
    ? null
    : requireNumericCursor({
      value: oldestPendingOrderId,
      field: "pending or unresolved order ID",
      symbol,
    })
  let anchorOrderId = storedOrderId
  if (anchorOrderId === null || (pendingOrderId !== null && pendingOrderId < anchorOrderId)) {
    anchorOrderId = pendingOrderId
  }
  if (anchorOrderId === null) {
    return {
      orderId: 0,
      lastOrderId: -1,
      anchorOrderId: null,
      lastTradeId: cursor.lastTradeId ?? null,
      lastExecutedAt: cursor.lastExecutedAt ?? null,
      fullRebuild: false,
    }
  }
  if (anchorOrderId >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError(`Stored Broker order history cursor cannot advance for ${symbol}`)
  }
  return {
    orderId: anchorOrderId,
    lastOrderId: anchorOrderId - 1,
    anchorOrderId: String(anchorOrderId),
    lastTradeId: cursor.lastTradeId ?? null,
    lastExecutedAt: cursor.lastExecutedAt ?? null,
    fullRebuild: false,
  }
}

async function resolveOrderHistoryCursor({ repositories, providerIdentity, environment, symbol, state, now, forceRebuild }) {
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
  if (forceRebuild === true || !Number.isSafeInteger(cursor.reconciliationVersion) || cursor.reconciliationVersion < RECONCILIATION_VERSION) {
    state.currentOperation = "ORDER_RECONCILIATION_BEGIN"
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
      lastTradeId: null,
      lastExecutedAt: null,
      fullRebuild: true,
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
  for (const [index, order] of page.entries()) {
    state.currentRecordIndex = index + 1
    state.currentBrokerOrderId = typeof order?.brokerOrderId === "string" ? order.brokerOrderId : null
    state.currentClientOrderId = typeof order?.clientOrderId === "string" ? order.clientOrderId : null
    state.currentTradeId = null
    nextOrderId = validateCanonicalOrder({
      order,
      symbol,
      lastOrderId: nextOrderId,
      providerIdentity,
    })
  }
  return {
    orders: page,
    lastOrderId: nextOrderId,
  }
}

async function persistOrderPage({ orders, repositories, providerIdentity, environment, now, state, orderPageCursor }) {
  for (const [index, order] of orders.entries()) {
    state.currentHistoryType = "orders"
    state.currentOperation = "ORDER_RECORD_PERSIST"
    state.currentPageCursor = orderPageCursor
    state.currentRecordIndex = index + 1
    state.currentBrokerOrderId = order.brokerOrderId
    state.currentClientOrderId = order.clientOrderId
    state.currentTradeId = null
    await persistCanonicalOrder({
      order,
      repositories,
      providerIdentity,
      environment,
      observedAt: new Date(now()).toISOString(),
      state,
    })
    await state.onProgress?.(createHistoryDiagnostics({
      state,
      historyPagesComplete: false,
    }))
  }
}

async function persistAndAdvanceOrderPage({
  validated,
  repositories,
  providerIdentity,
  environment,
  symbol,
  now,
  state,
  orderPageCursor,
}) {
  await persistOrderPage({
    orders: validated.orders,
    repositories,
    providerIdentity,
    environment,
    now,
    state,
    orderPageCursor,
  })
  const { lastOrderId } = validated
  if (Number.isFinite(Number(lastOrderId)) && Number(lastOrderId) >= 0) {
    state.currentHistoryType = "orders"
    state.currentOperation = "ORDER_CURSOR_SAVE"
    state.currentPageCursor = orderPageCursor
    state.currentRecordIndex = null
    state.currentBrokerOrderId = null
    state.currentClientOrderId = null
    state.currentTradeId = null
    await repositories.cursorRepository.saveOrderCursor({
      providerIdentity,
      environment,
      symbol,
      lastOrderId: String(lastOrderId),
      updatedAt: new Date(now()).toISOString(),
    })
  }
  state.currentOperation = "ORDER_PAGE_COMPLETE"
  await state.onProgress?.(createHistoryDiagnostics({
    state,
    historyPagesComplete: false,
  }))
  return lastOrderId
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
      throw new Error(`Saved broker ORDER_ID anchor ${anchorOrderId} was not found in history for ${symbol}; checkpoint was not advanced`)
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
    validated: result.validated,
    repositories,
    providerIdentity,
    environment,
    symbol,
    now,
    state,
    orderPageCursor: String(orderId),
  })
  return {
    pageLength: result.page.length,
    lastOrderId: nextOrderId,
  }
}

function resetOpenOrderProgress(state) {
  state.currentHistoryType = "orders"
  state.currentOperation = "OPEN_ORDERS_FETCH"
  state.currentPageCursor = null
  state.currentRecordIndex = null
  state.currentBrokerOrderId = null
  state.currentClientOrderId = null
  state.currentTradeId = null
}

async function readCurrentOpenOrders({ broker, symbol } = {}) {
  const result = await broker.getOpenOrders({ symbol })
  if (result?.ok !== true || !Array.isArray(result.data)) {
    const [providerError] = Array.isArray(result?.errors) ? result.errors : []
    throw new Error(
      `Unable to fetch current open orders for ${symbol}: ${providerError?.message ?? "invalid broker response"}`,
      { cause: providerError },
    )
  }
  return result.data
}

function resolveOpenOrderId({ openOrder, symbol, seenOrderIds } = {}) {
  const openOrderSymbol = openOrder?.symbol ?? openOrder?.market?.symbol
  const brokerOrderId = String(openOrder?.id ?? openOrder?.brokerOrderId ?? "")
  if (openOrderSymbol !== symbol || !/^\d+$/.test(brokerOrderId) || seenOrderIds.has(brokerOrderId)) {
    throw new TypeError(`Current open-order response contains an invalid or duplicate order identity for ${symbol}`)
  }
  seenOrderIds.add(brokerOrderId)
  return brokerOrderId
}

async function resolveCanonicalOpenOrder({ broker, symbol, brokerOrderId } = {}) {
  const result = await broker.getCanonicalOrder({
    symbol,
    orderId: brokerOrderId,
  })
  if (result?.ok !== true || !(result.data instanceof CanonicalOrder)) {
    const [providerError] = Array.isArray(result?.errors) ? result.errors : []
    throw new Error(
      `Unable to resolve current open order ${brokerOrderId} as a canonical order for ${symbol}`,
      { cause: providerError },
    )
  }
  const order = result.data
  if (order.market.symbol !== symbol || String(order.brokerOrderId) !== brokerOrderId) {
    throw new Error(`Current open order ${brokerOrderId} conflicts with its canonical broker lookup for ${symbol}`)
  }
  return order
}

async function persistCurrentOpenOrder({
  openOrder,
  index,
  broker,
  symbol,
  repositories,
  providerIdentity,
  environment,
  requestDelayMs,
  sleep,
  now,
  state,
  seenOrderIds,
} = {}) {
  const brokerOrderId = resolveOpenOrderId({
    openOrder,
    symbol,
    seenOrderIds,
  })
  state.currentOperation = "OPEN_ORDER_CANONICAL_LOOKUP"
  state.currentPageCursor = brokerOrderId
  state.currentRecordIndex = index + 1
  state.currentBrokerOrderId = brokerOrderId
  await waitBeforeRequest({
    state,
    requestDelayMs,
    sleep,
  })
  state.requestCount += 1
  const order = await resolveCanonicalOpenOrder({
    broker,
    symbol,
    brokerOrderId,
  })
  validateCanonicalOrderProviderIdentity({
    order,
    providerIdentity,
    symbol,
  })
  state.ordersObserved += 1
  state.currentClientOrderId = order.clientOrderId
  await persistCanonicalOrder({
    order,
    repositories,
    providerIdentity,
    environment,
    observedAt: new Date(now()).toISOString(),
    state,
  })
}

async function fetchCurrentOpenOrders({
  broker,
  symbol,
  repositories,
  providerIdentity,
  environment,
  requestDelayMs,
  sleep,
  now,
  state,
  skipOpenOrdersSnapshot = false,
}) {
  resetOpenOrderProgress(state)
  if (skipOpenOrdersSnapshot || typeof broker.getOpenOrders !== "function") {
    state.openOrdersSnapshotAvailable = false
    return
  }
  state.openOrdersSnapshotAvailable = true
  await waitBeforeRequest({
    state,
    requestDelayMs,
    sleep,
  })
  state.requestCount += 1
  const openOrders = await readCurrentOpenOrders({
    broker,
    symbol,
  })
  await state.onProgress?.(createHistoryDiagnostics({
    state,
    historyPagesComplete: false,
  }))
  const seenOrderIds = new Set()
  for (const [index, openOrder] of openOrders.entries()) {
    await persistCurrentOpenOrder({
      openOrder,
      index,
      broker,
      symbol,
      repositories,
      providerIdentity,
      environment,
      requestDelayMs,
      sleep,
      now,
      state,
      seenOrderIds,
    })
  }
}

async function reconcileNextOrderHistoryPage({ historyOptions, cursor, orderId, lastOrderId, requireAnchor } = {}) {
  return reconcileOrderHistoryPage({
    ...historyOptions,
    anchorOrderId: cursor.anchorOrderId,
    orderId,
    lastOrderId,
    requireAnchor,
  })
}

async function completeOrderHistoryScan({ cursor, lastOrderId, historyOptions } = {}) {
  await fetchCurrentOpenOrders({
    ...historyOptions,
  })
  return {
    ...cursor,
    lastOrderId: lastOrderId < 0 ? null : String(lastOrderId),
  }
}

function advanceOrderHistoryCursor({ lastOrderId, symbol, state } = {}) {
  if (lastOrderId >= Number.MAX_SAFE_INTEGER) {
    state.currentOperation = "ORDER_CURSOR_ADVANCE"
    throw new RangeError(`Broker order history cannot advance its cursor for ${symbol}`)
  }
  return lastOrderId + 1
}

function createOrderHistoryOptions(input = {}) {
  return {
    broker: input.broker,
    symbol: input.symbol,
    repositories: input.repositories,
    providerIdentity: input.providerIdentity,
    environment: input.environment,
    limit: input.limit,
    requestDelayMs: input.requestDelayMs,
    sleep: input.sleep,
    now: input.now,
    state: input.state,
    skipOpenOrdersSnapshot: input.skipOpenOrdersSnapshot,
  }
}

async function fetchRemainingOrderHistoryPages({ historyOptions, forceRebuild } = {}) {
  const cursor = await resolveOrderHistoryCursor({
    ...historyOptions,
    forceRebuild,
  })
  let { orderId, lastOrderId } = cursor
  let requireAnchor = cursor.anchorOrderId !== null
  while (true) {
    const page = await reconcileNextOrderHistoryPage({
      historyOptions,
      cursor,
      orderId,
      lastOrderId,
      requireAnchor,
    })
    requireAnchor = false
    const {
      pageLength,
      lastOrderId: nextLastOrderId,
    } = page
    lastOrderId = nextLastOrderId
    if (pageLength < historyOptions.limit) {
      return completeOrderHistoryScan({
        cursor,
        lastOrderId,
        historyOptions,
      })
    }
    orderId = advanceOrderHistoryCursor({
      lastOrderId,
      symbol: historyOptions.symbol,
      state: historyOptions.state,
    })
  }
}

async function fetchOrderHistoryForMarket(input) {
  const historyOptions = createOrderHistoryOptions(input)
  return fetchRemainingOrderHistoryPages({
    historyOptions,
    forceRebuild: input.forceRebuild,
  })
}

export { fetchOrderHistoryForMarket }
