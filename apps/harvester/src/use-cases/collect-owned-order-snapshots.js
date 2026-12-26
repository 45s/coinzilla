/**
 * Shared owned-order evidence collector.
 *
 * Fetches canonical order state, complete order history, and paginated fill
 * history, then verifies identity, Journal parity, and cumulative execution.
 * The collector keeps these reads under one completeness contract; follow-up
 * decomposition should isolate provider pagination from Journal parity only
 * after each failure boundary has direct regression coverage.
 */

import { CanonicalOrder, Fill, Order } from "@coinzilla/entities"
import { addDecimal, compareDecimal } from "@coinzilla/utils"
import { recoveryFailureError } from "./recovery-failure.js"

function assertJournalFillIdentityParity({
    fill,
    ownedOrder,
    journalFill,
    mismatch,
  }) {
  const expectedClientOrderId = journalFill.clientOrderId ?? ownedOrder.clientOrderId
  const actualClientOrderId = fill.clientOrderId ?? ownedOrder.clientOrderId
  if (
    fill.id !== journalFill.fillId ||
    String(fill.tradeId) !== journalFill.tradeId ||
    fill.brokerOrderId !== journalFill.brokerOrderId ||
    actualClientOrderId !== expectedClientOrderId ||
    expectedClientOrderId !== ownedOrder.clientOrderId ||
    fill.market.symbol !== journalFill.symbol ||
    fill.side !== journalFill.side ||
    fill.liquidityRole !== journalFill.liquidityRole ||
    fill.commissionStatus !== journalFill.commissionStatus
  ) {
    mismatch("identity or execution metadata")
  }
}

function assertJournalFillAmountParity({
    fill,
    journalFill,
    mismatch,
  }) {
  for (const [field, actual, expected] of [
    ["price", fill.price.amount, journalFill.price],
    ["quantity", fill.quantity.amount, journalFill.quantity],
    ["quoteQuantity", fill.quoteQuantity.amount, journalFill.quoteQuantity],
  ]) {
    if (compareDecimal({
      left: actual,
      right: expected,
    }) !== 0) {
      mismatch(field)
    }
  }
  if (journalFill.executedAt !== undefined && fill.executedAt !== journalFill.executedAt) {
    mismatch("transaction timestamp")
  }
}

function assertJournalFillCommissionParity({
    fill,
    journalFill,
    mismatch,
  }) {
  const actualCommissions = fill.commissions.map((commission) => ({
    amount: commission.amount.amount,
    assetId: commission.amount.asset.id,
    asset: commission.amount.asset.code,
  })).sort((...commissions) => {
    const [left, right] = commissions
    return `${left.assetId}:${left.asset}:${left.amount}`
      .localeCompare(`${right.assetId}:${right.asset}:${right.amount}`)
  })
  const expectedCommissions = [...journalFill.commissions].sort((...commissions) => {
    const [left, right] = commissions
    return `${left.assetId}:${left.asset}:${left.amount}`
      .localeCompare(`${right.assetId}:${right.asset}:${right.amount}`)
  })
  if (actualCommissions.length !== expectedCommissions.length) {
    mismatch("commission count")
  }
  for (let index = 0; index < actualCommissions.length; index += 1) {
    const actual = actualCommissions[index]
    const expected = expectedCommissions[index]
    if (
      actual.assetId !== expected.assetId ||
      actual.asset !== expected.asset ||
      compareDecimal({
        left: actual.amount,
        right: expected.amount,
      }) !== 0
    ) {
      mismatch("commission facts")
    }
  }
}

function assertJournalFillParity({ fill, ownedOrder, journalFill }) {
  const mismatch = (field) => {
    throw recoveryFailureError(
      new Error(`Canonical REST fill conflicts with durable Journal ${field} for execution ${fill.id}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_JOURNAL_FILL_PARITY",
      false,
    )
  }
  assertJournalFillIdentityParity({
    fill,
    ownedOrder,
    journalFill,
    mismatch,
  })
  assertJournalFillAmountParity({
    fill,
    journalFill,
    mismatch,
  })
  assertJournalFillCommissionParity({
    fill,
    journalFill,
    mismatch,
  })
}

async function readOpenOrders({ broker, symbol }) {
  let result
  try {
    result = await broker.getOpenOrders({ symbol })
  } catch (error) {
    throw recoveryFailureError(error, "ACCOUNTING_INTEGRITY", "OWNED_OPEN_ORDERS_READ_EXCEPTION", false)
  }
  if (result?.ok !== false && result?.ok !== true) {
    throw recoveryFailureError(
      new Error(`Open-order response is missing an explicit success flag for ${symbol}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_OPEN_ORDERS_RESPONSE",
      false,
    )
  }
  if (result.ok === false) {
    const cause = result?.errors?.find?.((error) => error instanceof Error)
    throw recoveryFailureError(
      new Error(`Open-order snapshot is incomplete or contains invalid Order records for ${symbol}`, { cause }),
      "REST_RECONCILIATION",
      "OWNED_OPEN_ORDERS_READ",
      true,
    )
  }
  if (!Array.isArray(result.data) || result.data.some((order) =>
    !(order instanceof Order) ||
    typeof order.id !== "string" ||
    typeof order.symbol !== "string" ||
    typeof order.originalQuantity !== "string" ||
    typeof order.executedQuantity !== "string" ||
    !["NEW", "PARTIALLY_FILLED"].includes(order.status)
  )) {
    throw recoveryFailureError(
      new Error(`Open-order snapshot is incomplete or contains invalid Order records for ${symbol}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_OPEN_ORDER_SNAPSHOT",
      false,
    )
  }
  return result.data
}

function validateCanonicalOrderHistory({ historyOrder, ownedOrder }) {
  const limitPriceMatches = historyOrder.limitPrice === undefined
    ? ownedOrder.limitPrice === undefined
    : ownedOrder.limitPrice !== undefined &&
      compareDecimal({
        left: historyOrder.limitPrice.amount,
        right: ownedOrder.limitPrice.amount,
      }) === 0
  if (
    historyOrder.brokerOrderId !== ownedOrder.brokerOrderId ||
    historyOrder.clientOrderId !== ownedOrder.clientOrderId ||
    historyOrder.market.id !== ownedOrder.market.id ||
    historyOrder.side !== ownedOrder.side ||
    historyOrder.type !== ownedOrder.type ||
    compareDecimal({
      left: historyOrder.originalQuantity.amount,
      right: ownedOrder.originalQuantity.amount,
    }) !== 0 ||
    !limitPriceMatches
  ) {
    throw recoveryFailureError(
      new Error(`REST order history conflicts with the registered Harvester order ${ownedOrder.brokerOrderId}`),
      "OWNERSHIP_INTEGRITY",
      "OWNED_ORDER_HISTORY_IDENTITY",
      false,
    )
  }
  if (historyOrder.status === "PENDING" || historyOrder.status === "UNKNOWN") {
    throw recoveryFailureError(
      new Error(`REST order history does not establish an authoritative state for ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_HISTORY_STATUS",
      false,
    )
  }
}

async function readCanonicalOrderHistory({ broker, ownedOrder }) {
  const { symbol } = ownedOrder.market
  let historyResult
  try {
    historyResult = await broker.getCanonicalOrderHistory({
      symbol,
      orderId: ownedOrder.brokerOrderId,
    })
  } catch (error) {
    throw recoveryFailureError(error, "ACCOUNTING_INTEGRITY", "OWNED_ORDER_HISTORY_READ_EXCEPTION", false)
  }
  if (historyResult?.ok !== false && historyResult?.ok !== true) {
    throw recoveryFailureError(
      new Error(`Canonical order history response is missing an explicit success flag for ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_HISTORY_RESPONSE",
      false,
    )
  }
  if (historyResult.ok === false) {
    const cause = historyResult?.errors?.find?.((error) => error instanceof Error)
    throw recoveryFailureError(
      new Error(`Canonical order history is incomplete for owned order ${ownedOrder.brokerOrderId}`, { cause }),
      "REST_RECONCILIATION",
      "OWNED_ORDER_HISTORY_READ",
      true,
    )
  }
  if (!Array.isArray(historyResult.data) || historyResult.data.length === 0) {
    throw recoveryFailureError(
      new Error(`Canonical order history is incomplete for owned order ${ownedOrder.brokerOrderId}`),
      "REST_RECONCILIATION",
      "OWNED_ORDER_HISTORY_READ",
      true,
    )
  }
  if (historyResult.data.length !== 1 || !(historyResult.data[0] instanceof CanonicalOrder)) {
    throw recoveryFailureError(
      new Error(`Canonical order history is incomplete or malformed for owned order ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_HISTORY_SHAPE",
      false,
    )
  }
  
  const [historyOrder] = historyResult.data
  validateCanonicalOrderHistory({
    historyOrder,
    ownedOrder,
  })
  return historyOrder
}

function assertMatchingOpenOrderIdentity({ openOrder, symbol, ownedOrder }) {
  if (!openOrder) {
    return
  }
  if (
    openOrder.symbol.toUpperCase() !== symbol.toUpperCase() ||
    openOrder.side !== ownedOrder.side ||
    openOrder.type !== ownedOrder.type
  ) {
    throw recoveryFailureError(
      new Error(`Open-order identity conflicts with canonical history for ${ownedOrder.brokerOrderId}`),
      "OWNERSHIP_INTEGRITY",
      "OWNED_OPEN_ORDER_IDENTITY",
      false,
    )
  }
}

function assertOpenOrderHistoryParity({ openOrder, ownedOrder, historyOrder }) {
  if (!openOrder) {
    return
  }
  const hasInvalidStatus = !["NEW", "PARTIALLY_FILLED"].includes(openOrder.status)
  const hasInvalidNewQuantity = openOrder.status === "NEW" &&
    compareDecimal({
      left: openOrder.executedQuantity,
      right: "0",
    }) !== 0
  const hasInvalidPartialQuantity = openOrder.status === "PARTIALLY_FILLED" &&
    compareDecimal({
      left: openOrder.executedQuantity,
      right: "0",
    }) === 0
  const hasOriginalQuantityMismatch = compareDecimal({
    left: openOrder.originalQuantity,
    right: ownedOrder.originalQuantity.amount,
  }) !== 0
  const exceedsCanonicalExecution = compareDecimal({
    left: openOrder.executedQuantity,
    right: historyOrder.executedQuantity.amount,
  }) > 0
  if (
    hasInvalidStatus ||
    hasInvalidNewQuantity ||
    hasInvalidPartialQuantity ||
    hasOriginalQuantityMismatch ||
    exceedsCanonicalExecution
  ) {
    throw recoveryFailureError(
      new Error(`Open-order snapshot conflicts with canonical history for ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_OPEN_ORDER_HISTORY_PARITY",
      false,
    )
  }
}

function assertActiveHistoryHasOpenOrder({ historyOrder, openOrder, ownedOrder }) {
  if (["OPEN", "PARTIALLY_FILLED"].includes(historyOrder.status) && !openOrder) {
    throw recoveryFailureError(
      new Error(`Owned order is active in history but missing from the open-order snapshot: ${ownedOrder.brokerOrderId}`),
      "REST_RECONCILIATION",
      "OWNED_OPEN_ORDER_SNAPSHOT_PARITY",
      true,
    )
  }
}

function readMatchingOpenOrder({ openOrdersBySymbol, symbol, ownedOrder, historyOrder }) {
  const matchingOpenOrders = openOrdersBySymbol.get(symbol).filter(
    (order) => order.id === ownedOrder.brokerOrderId,
  )
  if (matchingOpenOrders.length > 1) {
    throw recoveryFailureError(
      new Error(`Open-order snapshot contains duplicate owned order ${ownedOrder.brokerOrderId}`),
      "OWNERSHIP_INTEGRITY",
      "OWNED_OPEN_ORDER_DUPLICATE",
      false,
    )
  }
  const [openOrder] = matchingOpenOrders
  assertMatchingOpenOrderIdentity({
    openOrder,
    symbol,
    ownedOrder,
  })
  assertOpenOrderHistoryParity({
    openOrder,
    ownedOrder,
    historyOrder,
  })
  assertActiveHistoryHasOpenOrder({
    historyOrder,
    openOrder,
    ownedOrder,
  })
  return openOrder
}

async function readOwnedOrderFillPage({ broker, ownedOrder, fromId, fillPageLimit }) {
  let fillsResult
  try {
    fillsResult = await broker.getFills({
      symbol: ownedOrder.market.symbol,
      orderId: ownedOrder.brokerOrderId,
      ...(fromId === undefined ? {} : { fromId }),
      limit: fillPageLimit,
    })
  } catch (error) {
    throw recoveryFailureError(error, "ACCOUNTING_INTEGRITY", "OWNED_ORDER_FILL_HISTORY_READ_EXCEPTION", false)
  }
  if (fillsResult?.ok !== false && fillsResult?.ok !== true) {
    throw recoveryFailureError(
      new Error(`REST fill-history response is missing an explicit success flag for owned order ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_FILL_HISTORY_RESPONSE",
      false,
    )
  }
  if (fillsResult.ok === false) {
    const cause = fillsResult?.errors?.find?.((error) => error instanceof Error)
    throw recoveryFailureError(
      new Error(`REST fill history is incomplete or invalid for owned order ${ownedOrder.brokerOrderId}`, { cause }),
      "REST_RECONCILIATION",
      "OWNED_ORDER_FILL_HISTORY_READ",
      true,
    )
  }
  if (!Array.isArray(fillsResult.data) ||
      fillsResult.data.length > fillPageLimit ||
      fillsResult.data.some((fill) => !(fill instanceof Fill))) {
    throw recoveryFailureError(
      new Error(`REST fill history is incomplete or invalid for owned order ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_FILL_HISTORY_SHAPE",
      false,
    )
  }
  return fillsResult.data
}

function validateOwnedOrderFill({ fill, ownedOrder, journalFillsById, fillsById }) {
  if (
    fill.market.id !== ownedOrder.market.id ||
    fill.brokerOrderId !== ownedOrder.brokerOrderId ||
    fill.side !== ownedOrder.side ||
    (fill.clientOrderId !== undefined && fill.clientOrderId !== ownedOrder.clientOrderId)
  ) {
    throw recoveryFailureError(
      new Error(`REST fill identity conflicts with owned order ${ownedOrder.brokerOrderId}`),
      "OWNERSHIP_INTEGRITY",
    
    
      "OWNED_ORDER_FILL_IDENTITY",
      false,
    )
  }
  const journalFill = journalFillsById.get(fill.id)
  if (journalFill) {
    assertJournalFillParity({ fill, 
      ownedOrder, 
      journalFill })
  }
  const previous = fillsById.get(fill.id)
  if (previous && JSON.stringify(previous.value) !== JSON.stringify(fill.value)) {
    throw recoveryFailureError(
      new Error(`REST returned conflicting payloads for execution ID ${fill.id}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_FILL_DUPLICATE_CONFLICT",
      false,
    )
  }
  fillsById.set(fill.id, fill)
}

function advanceOwnedFillCursor({ fills, lastTradeId, ownedOrder }) {
  let nextTradeId = lastTradeId
  let pageLastTradeId
  for (const fill of fills) {
    if (typeof fill.tradeId !== "string" || !/^\d+$/.test(fill.tradeId)) {
      throw recoveryFailureError(
        new Error(`REST fill history cannot be paginated safely because trade ID is non-numeric for owned order ${ownedOrder.brokerOrderId}`),
        "ACCOUNTING_INTEGRITY",
        "OWNED_ORDER_FILL_PAGINATION_CURSOR_INVALID",
        false,
      )
    }
    const tradeId = BigInt(fill.tradeId)
    if (nextTradeId !== undefined && tradeId <= nextTradeId) {
      throw recoveryFailureError(
        new Error(`REST fill pagination did not advance strictly by trade ID for owned order ${ownedOrder.brokerOrderId}`),
        "ACCOUNTING_INTEGRITY",
        "OWNED_ORDER_FILL_PAGINATION_STALLED",
        false,
      )
    }
    nextTradeId = tradeId
    pageLastTradeId = tradeId
  }
  if (pageLastTradeId === undefined) {
    throw recoveryFailureError(
      new Error(`REST fill pagination returned a full empty page for owned order ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_FILL_PAGINATION_EMPTY_PAGE",
      false,
    )
  }
  const nextFromId = pageLastTradeId + 1n
  if (nextFromId > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw recoveryFailureError(
      new Error(`REST fill pagination trade ID exceeds the broker's safe cursor range for owned order ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_FILL_PAGINATION_RANGE",
      false,
    )
  }
  return {
    lastTradeId: pageLastTradeId,
    fromId: nextFromId.toString(),
  }
}

function sortOwnedOrderFills({ fillsById }) {
  return [...fillsById.values()].sort((...entries) => {
    const [left, right] = entries
    if (left.executedAt !== undefined && right.executedAt !== undefined &&
        left.executedAt !== right.executedAt) {
      return left.executedAt - right.executedAt
    }
    return left.tradeId.localeCompare(right.tradeId)
  })
}

function validateOwnedOrderFillCoverage({ fillsById, fills, journalFillsById, historyOrder, ownedOrder }) {
  const expectedJournalFillIds = [...journalFillsById.values()]
    .filter((journalFill) => journalFill.brokerOrderId === ownedOrder.brokerOrderId)
    .map((journalFill) => journalFill.fillId)
  for (const expectedFillId of expectedJournalFillIds) {
    if (!fillsById.has(expectedFillId)) {
      throw recoveryFailureError(
        new Error(`REST fill history is missing durable Journal execution ID ${expectedFillId}`),
        "ACCOUNTING_INTEGRITY",
        "OWNED_ORDER_FILL_JOURNAL_PARITY",
        false,
      )
    }
  }
  const reconciledQuantity = fills.reduce(
    (...entries) => {
      const [total, fill] = entries
      return addDecimal({ left: total, 
        right: fill.quantity.amount })
    },
    "0",
  )
  if (compareDecimal({
    left: reconciledQuantity,
    right: historyOrder.executedQuantity.amount,
  }) !== 0) {
    throw recoveryFailureError(
      new Error(`REST fill quantity does not reconcile with cumulative executed quantity for ${ownedOrder.brokerOrderId}`),
      "ACCOUNTING_INTEGRITY",
      "OWNED_ORDER_FILL_QUANTITY_PARITY",
      false,
    )
  }
}

async function readOwnedOrderFills({ broker, ownedOrder, journalFillsById }) {
  const fillsById = new Map()
  const fillPageLimit = 1000
  let fromId
  
  
  
  let lastTradeId
  let fillsComplete = false
  for (let page = 0; page < 10000; page += 1) {
    const pageFills = await readOwnedOrderFillPage({
      broker,
      ownedOrder,
      
      
      fromId,
      fillPageLimit,
    })
    for (const fill of pageFills) {
      validateOwnedOrderFill({ fill, 
        ownedOrder, 
        journalFillsById, 
        fillsById })
    }
    if (pageFills.length < fillPageLimit) {
      fillsComplete = 
      true
      break
    }
    const cursor = advanceOwnedFillCursor({ fills: pageFills, 
      lastTradeId, 
      ownedOrder })
    
    const {
      lastTradeId: nextLastTradeId,
      fromId: nextFromId,
    } = cursor
    lastTradeId = nextLastTradeId
    fromId = nextFromId
    if (page === 9999) {
      throw recoveryFailureError(
        new Error(`REST fill history exceeded the maximum supported pagination depth for owned order ${ownedOrder.brokerOrderId}`),
        "ACCOUNTING_INTEGRITY",
        "OWNED_ORDER_FILL_PAGINATION_LIMIT",
        false,
      )
    }
  }
  if (!fillsComplete) {
    throw recoveryFailureError(
      new Error(`REST fill history could not be proven complete for owned order ${ownedOrder.brokerOrderId}`),
      "REST_RECONCILIATION",
      "OWNED_ORDER_FILL_HISTORY_INCOMPLETE",
      true,
    )
  }
  const fills = sortOwnedOrderFills({ fillsById })
  return { fillsById, 
    fills }
}

  
  
  
async function createOwnedOrderSnapshot({ broker, ownedOrder, openOrdersBySymbol, journalFillsById }) {
  const { symbol } = ownedOrder.market
  const historyOrder = await readCanonicalOrderHistory({ broker, 
    ownedOrder })
  readMatchingOpenOrder({ openOrdersBySymbol, 
    symbol, 
    ownedOrder, 
    historyOrder })
  const { fillsById, fills } = await readOwnedOrderFills({
    broker,
    ownedOrder,
    
    journalFillsById,
  })
  validateOwnedOrderFillCoverage({
    fillsById,
    fills,
    journalFillsById,
    historyOrder,
    ownedOrder,
  })
  return { ownedOrder, 
    historyOrder, 
    fills, 
    fillIds: new Set(fillsById.keys()) }
}
  

async function collectOwnedOrderSnapshots({ broker, journalFillsById, ownedOrders }) {
  const symbols = [...new Set(ownedOrders.map((order) => order.market.symbol))]
  const [firstSymbol] = symbols
  let affectedSymbol = firstSymbol
  try {
    const openOrdersBySymbol = new Map()
    for (const symbol of symbols) {
      affectedSymbol = symbol
      openOrdersBySymbol.set(symbol, await readOpenOrders({ broker, 
        symbol }))
    }

    const snapshots = []
    for (const ownedOrder of ownedOrders) {
      const { symbol } = ownedOrder.market
      affectedSymbol = symbol
      snapshots.push(await createOwnedOrderSnapshot({
        broker,
        ownedOrder,
        openOrdersBySymbol,
        journalFillsById,
      }))
    }
    return { snapshots, 
      symbols }
  } catch (caught) {
    const recoveryError = caught instanceof Error ? caught : new Error(String(caught), { cause: caught })
    recoveryError.reconciliationSymbol = affectedSymbol
    recoveryError.recoveryFailure = recoveryError.recoveryFailure ?? {
      category: "ACCOUNTING_INTEGRITY",
      stage: "UNCLASSIFIED_OWNED_ORDER_SNAPSHOT",
      retryable: false,
    }
    throw recoveryError
  }
}

/**
 * Collect and validate authoritative REST evidence for already-owned orders.
 * This workflow does not mutate the order registry or apply execution fills.
 */
/**
 * Create a collector for complete canonical owned-order and fill-history snapshots.
 *
 * @param {object} options
 * @param {object} options.broker - Broker adapter exposing open-order, canonical-history and fill-history reads.
 * @param {Map<string, object>} [options.journalFillsById] - Durable Journal fill facts keyed by execution identity.
 * @returns {(options: object) => Promise<object>} Collector that returns validated order/fill evidence or a structured failure.
 */
export function makeCollectOwnedOrderSnapshots({ broker, journalFillsById } = {}) {
  return ({ ownedOrders } = {}) => collectOwnedOrderSnapshots({
    broker,
    journalFillsById,
    ownedOrders,
  })
}
