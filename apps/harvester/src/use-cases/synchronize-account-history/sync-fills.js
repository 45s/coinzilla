import { Fill } from "@coinzilla/entities"
import { requireNumericCursor, validatePage } from "./helpers/validate-input.js"
import {
  createEnrichedFill,
  createSourceEvent,
  mapCanonicalFill,
} from "./helpers/map-history-records.js"
import { waitBeforeRequest } from "./wait-before-request.js"

function validateCanonicalFill({ fill, symbol, orderId, lastTradeId, state }) {
  if (
    !(fill instanceof Fill) ||
    fill.market.symbol !== symbol ||
    fill.market.venue !== "binance" ||
    fill.brokerOrderId !== String(orderId)
  ) {
    throw new TypeError(`Binance order trade history returned a non-canonical, wrong-market, or wrong-order fill for ${symbol}:${orderId}`)
  }
  const tradeId = requireNumericCursor({
    value: fill.tradeId,
    field: "trade ID",
    symbol,
  })
  if (tradeId <= lastTradeId) {
    throw new Error(`Binance order trade history cursor is not strictly increasing for ${symbol}:${orderId}`)
  }
  if (!Number.isSafeInteger(fill.executedAt) || fill.executedAt < 0) {
    throw new TypeError(`Binance order trade history is missing a valid execution timestamp for ${symbol}:${orderId}`)
  }
  const key = `${fill.market.id}:${fill.tradeId}`
  if (state.fillIds.has(key)) {
    throw new Error(`Binance order trade history contains duplicate execution identity ${key}`)
  }
  state.fillIds.add(key)
  return tradeId
}

async function createEnrichedCanonicalFill({ fill, repositories, providerIdentity, environment, state }) {
  const orderKey = `${fill.market.id}:${fill.brokerOrderId}`
  let clientOrderId = state.ordersByBrokerId.get(orderKey)
  if (clientOrderId === undefined) {
    clientOrderId = await repositories.orderRepository.findByExchangeOrderIdentity({
      providerIdentity,
      environment,
      marketId: fill.market.id,
      brokerOrderId: fill.brokerOrderId,
    })
  }
  return createEnrichedFill({
    fill,
    clientOrderId,
    providerIdentity,
  })
}

async function persistCanonicalFill({ fill, enrichedFill, repositories, providerIdentity, environment, observedAt, state }) {
  const canonicalFill = enrichedFill ?? await createEnrichedCanonicalFill({
    fill,
    repositories,
    providerIdentity,
    environment,
    state,
  })
  const sourceEvent = createSourceEvent({
    id: `exchange-history-fill:${providerIdentity.providerInstanceId}:${canonicalFill.market.id}:${canonicalFill.tradeId}`,
    name: "execution.fill_history_reconciled",
    observedAt,
  })
  await repositories.fillRepository.upsert({
    fill: mapCanonicalFill({
      fill: canonicalFill,
    }),
    canonicalFill,
    sourceEvent,
    environment,
    ingestionSource: "exchange_history",
  })
  state.fillsPersisted += 1
  state.lastPersistedTradeId = canonicalFill.tradeId
  state.lastExecutedAt = canonicalFill.executedAt
}

async function requestOrderFillPage({ broker, symbol, orderId, fromId, limit, requestDelayMs, sleep, state }) {
  state.currentHistoryType = "trades"
  state.currentOperation = "ORDER_TRADE_PAGE_FETCH"
  state.currentPageCursor = `order:${orderId}/trade:${fromId}`
  state.currentRecordIndex = null
  state.currentBrokerOrderId = String(orderId)
  state.currentClientOrderId = null
  state.currentTradeId = null
  await waitBeforeRequest({
    state,
    requestDelayMs,
    sleep,
  })
  state.requestCount += 1
  state.fillPagesChecked += 1
  const result = await broker.getFills({
    symbol,
    orderId,
    fromId,
    limit,
  })
  return validatePage({
    result,
    symbol,
    limit,
    historyType: "order trade",
  })
}

function validateOrderFillPage({ page, symbol, orderId, lastTradeId, state }) {
  state.currentOperation = "ORDER_TRADE_PAGE_VALIDATE"
  state.fillsObserved += page.length
  let nextTradeId = lastTradeId
  const fills = []
  for (const [index, fill] of page.entries()) {
    state.currentRecordIndex = index + 1
    state.currentTradeId = typeof fill?.tradeId === "string" ? fill.tradeId : null
    state.currentBrokerOrderId = typeof fill?.brokerOrderId === "string" ? fill.brokerOrderId : String(orderId)
    state.currentClientOrderId = typeof fill?.clientOrderId === "string" ? fill.clientOrderId : null
    nextTradeId = validateCanonicalFill({
      fill,
      symbol,
      orderId,
      lastTradeId: nextTradeId,
      state,
    })
    fills.push(fill)
  }
  return {
    fills,
    lastTradeId: nextTradeId,
  }
}

async function persistOrderFillPage({ fills, repositories, providerIdentity, environment, now, state }) {
  const canonicalFills = []
  for (const [index, fill] of fills.entries()) {
    state.currentOperation = "FILL_PAGE_ENRICH"
    state.currentRecordIndex = index + 1
    state.currentTradeId = fill.tradeId
    state.currentBrokerOrderId = fill.brokerOrderId
    state.currentClientOrderId = typeof fill.clientOrderId === "string" ? fill.clientOrderId : null
    canonicalFills.push(await createEnrichedCanonicalFill({
      fill,
      repositories,
      providerIdentity,
      environment,
      state,
    }))
  }
  if (canonicalFills.length === 0) {
    return
  }
  const observedAt = new Date(now()).toISOString()
  if (typeof repositories.fillRepository.upsertPage === "function") {
    state.currentOperation = "FILL_PAGE_PERSIST"
    await repositories.fillRepository.upsertPage({
      canonicalFills,
      environment,
      orderId: canonicalFills[0].brokerOrderId,
      lastTradeId: canonicalFills.at(-1).tradeId,
      updatedAt: observedAt,
    })
    state.fillsPersisted += canonicalFills.length
    state.lastPersistedTradeId = canonicalFills.at(-1).tradeId
    state.lastExecutedAt = canonicalFills.at(-1).executedAt
    return
  }
  for (const canonicalFill of canonicalFills) {
    state.currentOperation = "FILL_RECORD_PERSIST"
    await persistCanonicalFill({
      fill: canonicalFill,
      enrichedFill: canonicalFill,
      repositories,
      providerIdentity,
      environment,
      observedAt,
      state,
    })
  }
}

/**
 * Reconcile every execution for one order. The trade ID is only a page cursor
 * inside this order; the durable account-history checkpoint remains ORDER_ID.
 * Replaying from zero is intentional; compact position repositories use the
 * persisted broker trade cursor to make each page idempotent.
 */
async function saveOrderTradeCursor({ repositories, providerIdentity, environment, symbol, validated, now, state }) {
  state.currentOperation = "TRADE_CURSOR_SAVE"
  await repositories.cursorRepository.saveTradeCursor({
    providerIdentity,
    environment,
    symbol,
    lastTradeId: String(validated.lastTradeId),
    lastExecutedAt: state.lastExecutedAt,
    updatedAt: new Date(now()).toISOString(),
  })
}

async function persistOrderFillPageAndCursor({
  page,
  validated,
  repositories,
  providerIdentity,
  environment,
  symbol,
  now,
  state,
}) {
  await persistOrderFillPage({
    fills: validated.fills,
    repositories,
    providerIdentity,
    environment,
    now,
    state,
  })
  if (page.length > 0) {
    await saveOrderTradeCursor({
      repositories,
      providerIdentity,
      environment,
      symbol,
      validated,
      now,
      state,
    })
  }
}

async function reconcileOrderFillPage({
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
  fromId,
  lastTradeId,
}) {
  const orderId = order.brokerOrderId
  const page = await requestOrderFillPage({
    broker,
    symbol,
    orderId,
    fromId,
    limit,
    requestDelayMs,
    sleep,
    state,
  })
  const validated = validateOrderFillPage({
    page,
    symbol,
    orderId,
    lastTradeId,
    state,
  })
  await persistOrderFillPageAndCursor({
    page,
    validated,
    repositories,
    providerIdentity,
    environment,
    symbol,
    now,
    state,
  })
  return {
    pageLength: page.length,
    lastTradeId: validated.lastTradeId,
  }
}

/**
 * Reconcile every execution for one order. The trade ID is only a page cursor
 * inside this order; the durable account-history checkpoint remains ORDER_ID.
 * Replaying from zero is intentional and safe because execution upserts are
 * immutable and idempotent.
 */
async function fetchFillHistoryForOrder({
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
}) {
  let fromId = 0
  let lastTradeId = -1
  while (true) {
    const page = await reconcileOrderFillPage({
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
      fromId,
      lastTradeId,
    })
    const { lastTradeId: nextTradeId } = page
    lastTradeId = nextTradeId
    if (page.pageLength < limit) {
      return
    }
    if (lastTradeId >= Number.MAX_SAFE_INTEGER) {
      state.currentOperation = "ORDER_TRADE_CURSOR_ADVANCE"
      throw new RangeError(`Binance order trade history cannot advance its cursor for ${symbol}:${order.brokerOrderId}`)
    }
    fromId = lastTradeId + 1
  }
}

export { fetchFillHistoryForOrder }
