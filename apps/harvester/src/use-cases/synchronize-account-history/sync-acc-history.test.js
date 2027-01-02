import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { addDecimal, compareDecimal } from "@coinzilla/utils"
import { synchronizeAccountHistory } from "./index.js"
import { persistMarketFillPage } from "./sync-fills.js"

const identity = Object.freeze({
  providerInstanceId: "binance-primary",
  providerType: "binance",
  accountId: "binance-account",
})
const baseAsset = new Asset({
  id: "btc",
  code: "BTC",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset,
  quoteAsset,
})

function createOrder({ orderId = "10", executed = "0.1", orderMarket = market, clientOrderId, providerIdentity = identity, status = executed === "0" ? "OPEN" : "FILLED" } = {}) {
  return new CanonicalOrder({
    ...providerIdentity,
    clientOrderId: clientOrderId ?? `harvester-${orderId}`,
    brokerOrderId: orderId,
    market: orderMarket,
    side: "BUY",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "100",
      asset: orderMarket.quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "0.1",
      asset: orderMarket.baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executed,
      asset: orderMarket.baseAsset,
    }),
    status,
    createdAt: 100,
    updatedAt: 200,
    completedAt: 200,
  })
}

function createFill({ tradeId = "1", orderId = "10", fillMarket = market, clientOrderId, providerIdentity = identity } = {}) {
  return new Fill({
    ...providerIdentity,
    tradeId,
    brokerOrderId: orderId,
    clientOrderId: clientOrderId === null ? undefined : clientOrderId ?? `harvester-${orderId}`,
    market: fillMarket,
    side: "BUY",
    price: new Money({
      amount: "100",
      asset: fillMarket.quoteAsset,
    }),
    quantity: new Quantity({
      amount: "0.1",
      asset: fillMarket.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: fillMarket.quoteAsset,
    }),
    liquidityRole: "MAKER",
    executedAt: 200,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function findStoredOrder({ orders, record } = {}) {
  return orders.find((candidate) => candidate.id === record.id) ?? null
}

function canRemoveStoredOrder({ orders, record, fillsReconciled } = {}) {
  const current = findStoredOrder({
    orders,
    record,
  })
  if (!current) {
    return true
  }
  if (fillsReconciled !== true
    || !["FILLED", "CANCELED", "CANCELLED", "EXPIRED", "REJECTED"].includes(current.status)) {
    return false
  }
  return compareDecimal({
    left: String(current.executedQuantity ?? "0"),
    right: String(current.reconciledFillQuantity ?? "0"),
  }) === 0
}

function upsertStoredOrder({ orders, orderIdentities, record } = {}) {
  const existingIndex = orders.findIndex(({ id }) => id === record.id)
  const current = existingIndex === -1 ? null : orders[existingIndex]
  const persisted = {
    ...record,
    reconciledFillQuantity: current?.reconciledFillQuantity ?? "0",
    lastReconciledTradeId: current?.lastReconciledTradeId ?? null,
  }
  if (existingIndex === -1) {
    orders.push(persisted)
  } else {
    orders[existingIndex] = persisted
  }
  orderIdentities.set(`${record.market.id}:${record.brokerOrderId}`, record.clientOrderId)
}

function listStoredPendingOrders({ orders, providerIdentity, environment } = {}) {
  return orders.filter((order) =>
    order.providerType === providerIdentity.providerType
    && order.providerInstanceId === providerIdentity.providerInstanceId
    && order.accountId === providerIdentity.accountId
    && order.environment === environment)
}

function groupFillsByOrder(fills) {
  const grouped = new Map()
  for (const fill of fills) {
    const key = `${fill.market.id}:${fill.brokerOrderId}`
    const group = grouped.get(key) ?? []
    group.push(fill)
    grouped.set(key, group)
  }
  return grouped
}

function reconcileStoredOrderFills({ orders, key, fills } = {}) {
  const current = orders.find((order) => `${order.market.id}:${order.brokerOrderId}` === key)
  if (!current) {
    return 0
  }
  const cursor = current.lastReconciledTradeId
  const newFills = fills.filter((fill) =>
    cursor === null || cursor === undefined || BigInt(fill.tradeId) > BigInt(cursor))
  if (newFills.length === 0) {
    return 0
  }
  const addedQuantity = newFills.reduce((...pair) => {
    const [total, fill] = pair
    return addDecimal({
      left: total,
      right: fill.quantity.amount,
    })
  }, "0")
  current.reconciledFillQuantity = addDecimal({
    left: current.reconciledFillQuantity ?? "0",
    right: addedQuantity,
  })
  current.lastReconciledTradeId = String(newFills.at(-1).tradeId)
  return newFills.length
}

function applyStoredOrderFillPage({ orders, fills } = {}) {
  let ordersUpdated = 0
  let fillsReconciled = 0
  for (const [key, orderFills] of groupFillsByOrder(fills)) {
    const reconciled = reconcileStoredOrderFills({
      orders,
      key,
      fills: orderFills,
    })
    if (reconciled > 0) {
      ordersUpdated += 1
      fillsReconciled += reconciled
    }
  }
  return {
    ordersUpdated,
    fillsReconciled,
  }
}

function removeStoredOrder({ orders, record, fillsReconciled } = {}) {
  if (!canRemoveStoredOrder({
    orders,
    record,
    fillsReconciled,
  })) {
    return false
  }
  const index = orders.findIndex(({ id }) => id === record.id)
  if (index === -1) {
    return false
  }
  orders.splice(index, 1)
  return true
}

function createOrderRepository({ orders, orderIdentities }) {
  return {
    upsertHistorical: async (record) => upsertStoredOrder({
      orders,
      orderIdentities,
      record,
    }),
    findByExchangeOrderIdentity: async ({ marketId, brokerOrderId }) =>
      orderIdentities.get(`${marketId}:${brokerOrderId}`) ?? null,
    getOldestPendingOrderId: async ({ symbol }) => {
      const unresolvedOrders = orders.filter((order) => order.market.symbol === symbol)
      const oldestOrderId = Math.min(...unresolvedOrders.map(({ brokerOrderId }) => Number(brokerOrderId)))
      return Number.isFinite(oldestOrderId) ? String(oldestOrderId) : null
    },
    listPendingOrders: async (input) => listStoredPendingOrders({
      orders,
      ...input,
    }),
    applyFillPage: async ({ fills }) => applyStoredOrderFillPage({
      orders,
      fills,
    }),
    canRemoveReconciledTerminalOrder: async (input) => canRemoveStoredOrder({
      orders,
      ...input,
    }),
    removeReconciledTerminalOrder: async (input) => removeStoredOrder({
      orders,
      ...input,
    }),
  }
}

function createFillRepository({ fills, orderRepository }) {
  return {
    upsertPage: async ({ canonicalFills, environment }) => {
      for (const canonicalFill of canonicalFills) {
        const input = {
          fill: {
            ...canonicalFill,
            fillId: canonicalFill.id,
          },
          environment,
        }
        const existingIndex = fills.findIndex(({ fill }) => fill.fillId === input.fill.fillId)
        if (existingIndex === -1) {
          fills.push(input)
        } else {
          fills[existingIndex] = input
        }
      }
      await orderRepository.applyFillPage({ fills: canonicalFills })
    },
  }
}

function createCursorRepository({ cursors, rebuilds }) {
  return {
    get: async ({ symbol }) => cursors.get(symbol) ?? {
      lastOrderId: null,
      lastTradeId: null,
      lastExecutedAt: null,
      reconciliationVersion: 0,
    },
    saveOrderCursor: async ({ symbol, lastOrderId }) => {
      const current = cursors.get(symbol) ?? {}
      cursors.set(symbol, {
        ...current,
        lastOrderId,
      })
    },
    saveTradeCursor: async ({ symbol, lastTradeId, lastExecutedAt }) => {
      const current = cursors.get(symbol) ?? {}
      cursors.set(symbol, {
        ...current,
        lastTradeId,
        lastExecutedAt,
      })
    },
    beginHistoryReconciliation: async ({ symbol }) => {
      rebuilds.push(symbol)
      cursors.set(symbol, {
        lastOrderId: null,
        lastTradeId: null,
        lastExecutedAt: null,
        reconciliationVersion: 0,
      })
    },
    markHistoryReconciled: async ({ symbol, version }) => {
      const current = cursors.get(symbol) ?? {}
      cursors.set(symbol, {
        ...current,
        reconciliationVersion: version,
      })
    },
  }
}

function createRepositories() {
  const orders = []
  const fills = []
  const cursors = new Map()
  const rebuilds = []
  const orderIdentities = new Map()
  const orderRepository = createOrderRepository({
    orders,
    orderIdentities,
  })
  const fillRepository = createFillRepository({
    fills,
    orderRepository,
  })
  return {
    orders,
    fills,
    cursors,
    rebuilds,
    orderRepository,
    fillRepository,
    cursorRepository: createCursorRepository({
      cursors,
      rebuilds,
    }),
  }
}

function resolvePagedBrokerMarket({ orders, fills, symbol } = {}) {
  const existing = [...orders, ...fills].find((record) => record.market.symbol === symbol)?.market
  if (existing) {
    return existing
  }
  const baseCode = symbol.replace(/USDT$/, "")
  return new Market({
    venue: "binance",
    symbol,
    baseAsset: new Asset({
      id: baseCode.toLowerCase(),
      code: baseCode,
    }),
    quoteAsset,
  })
}

function compareTradeIds(trades = []) {
  const [left, right] = trades
  return Number(left.tradeId) - Number(right.tradeId)
}

function createPagedBroker({ orders, fills, calls }) {
  return {
    getMarketMetadata: ({ symbol }) => ({
      market: resolvePagedBrokerMarket({
        orders,
        fills,
        symbol,
      }),
    }),
    getOpenOrders: async ({ symbol }) => ({
      ok: true,
      data: orders.filter((order) =>
        order.market.symbol === symbol && ["OPEN", "NEW", "PARTIALLY_FILLED"].includes(order.status))
        .map((order) => ({
          id: order.brokerOrderId,
          symbol,
          market: order.market,
        })),
    }),
    getCanonicalOrder: async ({ symbol, orderId }) => ({
      ok: true,
      data: orders.find((order) =>
        order.market.symbol === symbol && String(order.brokerOrderId) === String(orderId)) ?? null,
    }),
    getCanonicalOrderHistory: async (input) => {
      calls.orders.push(input)
      const page = orders
        .filter((order) => order.market.symbol === input.symbol && Number(order.brokerOrderId) >= input.orderId)
        .slice(0, input.limit)
      return {
        ok: true,
        data: page,
      }
    },
    getFills: async (input) => {
      calls.fills.push(input)
      const page = fills
        .filter((fill) =>
          fill.market.symbol === input.symbol
          && (input.fromId === undefined || Number(fill.tradeId) >= input.fromId))
        .sort((...trades) => compareTradeIds(trades))
        .slice(0, input.limit)
      return {
        ok: true,
        data: page,
      }
    },
  }
}


test("reconciles an existing legacy Ledger non-destructively from the oldest available order history", async () => {
  const repositories = createRepositories()
  repositories.cursors.set("BTCUSDT", {
    lastOrderId: "999",
    lastTradeId: "5000",
    lastExecutedAt: 200,
    reconciliationVersion: 0,
  })
  const preservedExecution = { fill: { fillId: "pre-existing-execution" } }
  repositories.fills.push(preservedExecution)
  const calls = {
    orders: [],
    fills: [],
  }
  const legacyFill = createFill({
    tradeId: "1",
    orderId: "10",
  })
  const broker = createPagedBroker({
    orders: [
      createOrder({
        orderId: "10",
      }),
    ],
    fills: [legacyFill],
    calls,
  })

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; "))
  assert.equal(calls.orders[0].orderId, 0, "A legacy trade-ID cursor must trigger a one-time scan from the provider's earliest queryable order.")
  assert.equal(repositories.fills.includes(preservedExecution), true, "Existing Ledger executions must never be deleted during reconciliation.")
  assert.equal(repositories.fills.length, 2, "Available missing executions must be inserted alongside existing records.")
  assert.equal(repositories.cursors.get("BTCUSDT").lastOrderId, "10")
  assert.equal(repositories.cursors.get("BTCUSDT").reconciliationVersion, 1, "Only a fully completed backfill may mark the new checkpoint format active.")
})


test("fails closed when the saved ORDER_ID anchor is absent from broker history", async () => {
  const repositories = createRepositories()
  repositories.cursors.set("BTCUSDT", {
    lastOrderId: "10",
    lastTradeId: "50",
    lastExecutedAt: 200,
    reconciliationVersion: 1,
  })
  const calls = {
    orders: [],
    fills: [],
  }
  const laterFill = createFill({
    tradeId: "51",
    orderId: "11",
  })
  const broker = createPagedBroker({
    orders: [
      createOrder({
        orderId: "11",
      }),
    ],
    fills: [laterFill],
    calls,
  })

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false, "A missing anchor must never be treated as an empty or successful continuation.")
  const [error] = result.errors
  const [failure] = error.historyDiagnostics.failures
  assert.match(error.cause.errors[0].message, /ORDER_ID anchor 10 was not found/)
  assert.equal(failure.failureStage, "ORDER_ANCHOR_VALIDATE")
  assert.equal(repositories.cursors.get("BTCUSDT").lastOrderId, "10", "The durable checkpoint must remain unchanged.")
  assert.equal(repositories.fills.length, 0, "No fills may be imported from a history page whose anchor is missing.")
  assert.equal(calls.fills.length, 0, "The synchronizer must not continue to executions after losing the anchor.")
})

test("reconciles late fills for an older order through the symbol-wide trade cursor", async () => {
  const repositories = createRepositories()
  repositories.cursors.set("BTCUSDT", {
    lastOrderId: "10",
    lastTradeId: "999",
    lastExecutedAt: 200,
    reconciliationVersion: 1,
  })
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [
      createOrder({ orderId: "10" }),
      createOrder({ orderId: "11" }),
    ],
    fills: [
      createFill({
        tradeId: "1000",
        orderId: "10",
        executedAt: 201,
      }),
      createFill({
        tradeId: "1001",
        orderId: "11",
        executedAt: 202,
      }),
    ],
    calls,
  })

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; "))
  assert.equal(calls.orders[0].orderId, 10, "The last persisted ORDER_ID must be fetched inclusively as the reconciliation anchor.")
  assert.deepEqual(
    calls.fills.map(({ fromId }) => fromId),
    [1000],
    "The account trade reader must resume once per market from the durable global trade cursor.",
  )
  assert.deepEqual(
    repositories.fills.map(({ fill }) => fill.tradeId).sort(),
    ["1000", "1001"],
    "Late fills on an older pending order are recovered by their globally increasing broker trade IDs.",
  )
  assert.equal(repositories.cursors.get("BTCUSDT").lastOrderId, "11")
})

test("paginates configured-market order and trade history and persists exchange provenance", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder()],
    fills: [createFill()],
    calls,
  })
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; "))
  assert.equal(result.data.historyScope, "CONFIGURED_MARKETS")
  assert.equal(result.data.marketUniverseComplete, false)
  assert.equal(result.data.retentionCoverageConfirmed, false)
  assert.equal(result.data.ordersPersisted, 1)
  assert.equal(result.data.fillsPersisted, 1)
  assert.equal(result.data.lastPersistedOrderId, "10", "Completed diagnostics must retain the final persisted broker ORDER_ID.")
  assert.equal(result.data.lastPersistedOrderMarket, "BTCUSDT", "The retained ORDER_ID must identify its market.")
  assert.ok(
    calls.orders.every(({ includeFollowingOrders }) => includeFollowingOrders === true),
    "Every historical order scan must explicitly request inclusive lower-bound pagination.",
  )
  assert.equal(repositories.orders.length, 0, "A terminal order must leave compact pending storage after its executed quantity is fully reconciled to broker fills.")
  assert.equal(repositories.fills[0].environment, "testnet", "The compact fill projection must retain its trading environment scope.")
  assert.equal(repositories.fills[0].fill.clientOrderId, "harvester-10")
  assert.deepEqual(
    calls.orders.map(({ orderId }) => orderId),
    [0, 11],
  )
  assert.deepEqual(
    calls.fills.map(({ fromId }) => fromId),
    [undefined, 2],
  )
})

test("publishes the last persisted execution in market progress after the trade cursor is saved", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder()],
    fills: [createFill()],
    calls,
  })
  const progress = []
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
    onProgress: async (diagnostics) => {
      progress.push({
        ...diagnostics,
        cursor: repositories.cursors.get("BTCUSDT"),
      })
    },
  })
  const persistedPage = progress.find(({ lastPersistedTradeId }) => lastPersistedTradeId === "1")

  assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; "))
  assert.ok(persistedPage, "The saved trade page must publish current progress.")
  assert.equal(persistedPage.currentMarket, "BTCUSDT")
  assert.equal(persistedPage.lastPersistedOrderId, "10")
  assert.equal(persistedPage.lastExecutedAt, 200)
  assert.equal(persistedPage.cursor.lastTradeId, "1")
  assert.equal(persistedPage.cursor.lastExecutedAt, 200)
})

test("rejects exchange orders carrying a different provider or account identity", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder({
      providerIdentity: {
        ...identity,
        accountId: "different-account",
      },
    })],
    fills: [],
    calls,
  })
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false, "A mismatched exchange account must fail history synchronization.")
  const [error] = result.errors
  assert.match(error.cause.errors[0].message, /provider identity conflicts/i, "The failure must identify the provider-identity conflict.")
  assert.equal(repositories.orders.length, 0, "A foreign-account order must never be persisted under the configured account.")
  assert.equal(repositories.fills.length, 0, "No fill scan may proceed after an identity-conflicting order page.")
})

function createOrderWriteFailureScenario() {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [
      createOrder({
        orderId: "10",
        clientOrderId: "first-order",
      }),
      createOrder({
        orderId: "11",
        clientOrderId: "second-order",
      }),
    ],
    fills: [],
    calls,
  })
  const originalUpsert = repositories.orderRepository.upsertHistorical
  let failSecondOrder = true
  repositories.orderRepository.upsertHistorical = async (record) => {
    if (failSecondOrder && record.brokerOrderId === "11") {
      throw new Error("simulated second-order persistence failure")
    }
    await originalUpsert(record)
  }
  return {
    repositories,
    calls,
    input: {
      broker,
      symbols: ["BTCUSDT"],
      providerIdentity: identity,
      environment: "testnet",
      orderRepository: repositories.orderRepository,
      fillRepository: repositories.fillRepository,
      cursorRepository: repositories.cursorRepository,
      limit: 2,
      requestDelayMs: 0,
      now: () => 300,
    },
    allowRetry: () => {
      failSecondOrder = false
    },
  }
}

function assertOrderWriteFailure({ failed, repositories }) {
  assert.equal(failed.ok, false, "A failed record write must fail the current history page.")
  const [failureResult] = failed.errors
  const { historyDiagnostics: diagnostics } = failureResult
  const [failure] = diagnostics.failures
  assert.equal(diagnostics.failureCount, 1, "The failed order page must produce one market failure.")
  assert.equal(failure.market, "BTCUSDT", "The failed order page must identify its market.")
  assert.equal(failure.historyType, "orders", "The failure must identify order history.")
  assert.equal(failure.failureStage, "ORDER_RECORD_PERSIST", "The failure must identify the record persistence stage.")
  assert.equal(failure.pageCursor, "0", "The failed order page must retain its original cursor.")
  assert.equal(failure.recordIndex, 2, "The failure must identify the 1-based second record position.")
  assert.equal(failure.brokerOrderId, "11", "The failure must retain the exchange order ID.")
  assert.equal(failure.clientOrderId, "second-order", "The failure must retain the client order ID.")
  assert.equal(failure.lastPersistedOrderId, "10", "The failure must retain the last successfully persisted order ID.")
  assert.equal(diagnostics.orderPagesChecked, 1, "The failed page request must count as checked.")
  assert.equal(diagnostics.ordersPersisted, 1, "The successful first order write must be counted.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastOrderId, null, "A partial page write must not advance the order cursor.")
  assert.equal(repositories.orders.length, 1, "The successful first order must remain available for idempotent replay.")
}

function assertOrderWriteReplay({ retried, calls, repositories }) {
  assert.equal(retried.ok, true, "A retried page must complete after persistence recovers.")
  assert.deepEqual(
    calls.orders.map(({ orderId }) => orderId),
    [0, 0, 12],
    "The failed order page must be replayed from the beginning of the unfinished backfill before completion.",
  )
  assert.equal(repositories.orders.length, 2, "Replay must leave exactly one row for each canonical order.")
  assert.equal(repositories.cursors.get("BTCUSDT").lastOrderId, "11", "The cursor may advance only after the complete order page is persisted.")
}

test("replays a page after an order write failure without advancing its durable cursor", async () => {
  const scenario = createOrderWriteFailureScenario()
  const failed = await synchronizeAccountHistory(scenario.input)
  assertOrderWriteFailure({
    failed,
    repositories: scenario.repositories,
  })
  scenario.allowRetry()
  const retried = await synchronizeAccountHistory(scenario.input)
  assertOrderWriteReplay({
    retried,
    calls: scenario.calls,
    repositories: scenario.repositories,
  })
})



function createFillWriteFailureScenario() {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder({ orderId: "10" })],
    fills: [
      createFill({
        tradeId: "1",
        orderId: "10",
        clientOrderId: null,
      }),
      createFill({
        tradeId: "2",
        orderId: "10",
        clientOrderId: null,
      }),
    ],
    calls,
  })
  const originalUpsertPage = repositories.fillRepository.upsertPage
  let failSecondPage = true
  let pageCount = 0
  repositories.fillRepository.upsertPage = async (input) => {
    pageCount += 1
    if (failSecondPage && pageCount === 2) {
      throw new Error("simulated second trade-page persistence failure")
    }
    await originalUpsertPage(input)
  }
  return {
    repositories,
    calls,
    input: {
      broker,
      symbols: ["BTCUSDT"],
      providerIdentity: identity,
      environment: "testnet",
      orderRepository: repositories.orderRepository,
      fillRepository: repositories.fillRepository,
      cursorRepository: repositories.cursorRepository,
      limit: 1,
      requestDelayMs: 0,
      now: () => 300,
    },
    allowRetry: () => {
      failSecondPage = false
    },
  }
}

function assertFillWriteFailure({ failed, repositories }) {
  assert.equal(failed.ok, false, "A failed fill write must fail the current trade-history page.")
  const [failureResult] = failed.errors
  const { historyDiagnostics: diagnostics } = failureResult
  const [failure] = diagnostics.failures
  assert.equal(diagnostics.failureCount, 1, "The failed trade page must produce one market failure.")
  assert.equal(failure.historyType, "fills", "The failure must identify symbol-wide trade history.")
  assert.equal(failure.failureStage, "FILL_PAGE_PERSIST", "The failure must identify compact fill-page persistence.")
  assert.equal(failure.pageCursor, "2", "The failed symbol-wide trade page must retain its exact cursor.")
  assert.equal(failure.recordIndex, 1, "The failure must identify the 1-based record position within the failed page.")
  assert.equal(failure.tradeId, "2", "The failure must retain the exchange trade ID.")
  assert.equal(failure.brokerOrderId, "10", "The failed fill must retain its exchange order ID.")
  assert.equal(failure.lastPersistedTradeId, "1", "The failure must retain the last successfully persisted trade ID.")
  assert.equal(diagnostics.fillPagesChecked, 2, "Both the successful and failed trade-page requests must count as checked.")
  assert.equal(diagnostics.fillsPersisted, 1, "The successful first fill write must be counted.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastTradeId, "1", "The cursor may advance through the last fully persisted page, but not the failed page.")
  assert.equal(repositories.fills.length, 1, "The successful first fill must remain available for idempotent replay.")
}

function assertFillWriteReplay({ retried, calls, repositories }) {
  assert.equal(retried.ok, true, "A retried trade page must complete after persistence recovers.")
  assert.deepEqual(
    calls.fills.map(({ fromId }) => fromId),
    [undefined, 2, undefined, 2, 3],
    "The failed page must be replayed after the deterministic rebuild resets the interrupted projection.",
  )
  assert.equal(repositories.fills.length, 2, "Replay must leave exactly one row for each canonical fill.")
  assert.equal(repositories.cursors.get("BTCUSDT").lastTradeId, "2", "The cursor may advance only after every symbol-wide page is persisted.")
}

test("replays a trade page after a fill write failure without advancing its durable cursor", async () => {
  const scenario = createFillWriteFailureScenario()
  const failed = await synchronizeAccountHistory(scenario.input)
  assertFillWriteFailure({
    failed,
    repositories: scenario.repositories,
  })
  scenario.allowRetry()
  const retried = await synchronizeAccountHistory(scenario.input)
  assertFillWriteReplay({
    retried,
    calls: scenario.calls,
    repositories: scenario.repositories,
  })
})

test("rejects a historical fill carrying a different provider or account identity", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder()],
    fills: [createFill({
      providerIdentity: {
        ...identity,
        accountId: "different-account",
      },
    })],
    calls,
  })
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false, "A foreign-account execution must fail closed.")
  const [error] = result.errors
  assert.match(error.cause.errors[0].message, /provider identity conflicts/i, "The failure must identify the provider-identity conflict.")
  assert.equal(repositories.fills.length, 0, "A foreign-account fill must never be persisted under the configured account.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastOrderId, "10", "The independently persisted order-history checkpoint may advance after its records are durable.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastTradeId, null, "A rejected fill must not advance the trade checkpoint.")
  assert.equal(repositories.orders.length, 1, "The terminal order must remain unresolved until its fill quantity is reconciled.")
})

test("replays a fully persisted order page when its cursor write fails", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder()],
    fills: [],
    calls,
  })
  const { saveOrderCursor } = repositories.cursorRepository
  let failCursorWrite = true
  repositories.cursorRepository.saveOrderCursor = async (input) => {
    if (failCursorWrite) {
      throw new Error("simulated order cursor write failure")
    }
    await saveOrderCursor(input)
  }
  const input = {
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  }

  const failed = await synchronizeAccountHistory(input)
  assert.equal(failed.ok, false, "A failed cursor write must leave the page retryable.")
  const [failureResult] = failed.errors
  const [failure] = failureResult.historyDiagnostics.failures
  assert.equal(failure.failureStage, "ORDER_CURSOR_SAVE", "Diagnostics must distinguish cursor persistence from order-record persistence.")
  assert.equal(failure.pageCursor, "0", "Cursor failures must retain the original page start.")
  assert.equal(failure.lastPersistedOrderId, "10", "Cursor failures must report the final persisted order before advancement.")
  assert.equal(repositories.orders.length, 1, "The order page may be fully persisted before its cursor write fails.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastOrderId, null, "The failed cursor write must leave the durable order checkpoint unchanged.")

  failCursorWrite = false
  const retried = await synchronizeAccountHistory(input)
  assert.equal(retried.ok, true, "The fully persisted page must replay successfully after cursor storage recovers.")
  assert.deepEqual(calls.orders.map(({ orderId }) => orderId), [0, 0, 11], "A persisted page whose cursor write fails must replay before the next page is requested.")
  assert.equal(repositories.orders.length, 1, "The replay must remain idempotent at the order identity.")
  assert.equal(repositories.cursors.get("BTCUSDT").lastOrderId, "10", "The cursor may advance after the replayed page is complete.")
})

test("replays a fully persisted trade page when its cursor write fails", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder()],
    fills: [createFill({
      clientOrderId: null,
    })],
    calls,
  })
  const { saveTradeCursor } = repositories.cursorRepository
  let failCursorWrite = true
  repositories.cursorRepository.saveTradeCursor = async (input) => {
    if (failCursorWrite) {
      throw new Error("simulated trade cursor write failure")
    }
    await saveTradeCursor(input)
  }
  const input = {
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  }

  const failed = await synchronizeAccountHistory(input)
  assert.equal(failed.ok, false, "A failed trade cursor write must leave the page retryable.")
  const [failureResult] = failed.errors
  const [failure] = failureResult.historyDiagnostics.failures
  assert.equal(failure.failureStage, "TRADE_CURSOR_SAVE", "Diagnostics must distinguish cursor persistence from fill-record persistence.")
  assert.equal(failure.pageCursor, "1", "Trade cursor failures must retain the exact symbol-wide page cursor.")
  assert.equal(failure.lastPersistedTradeId, "1", "Trade cursor failures must report the final persisted trade before advancement.")
  assert.equal(repositories.fills.length, 1, "The fill page may be fully persisted before its cursor write fails.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastTradeId, null, "The failed trade cursor write must leave the durable cursor unchanged.")

  failCursorWrite = false
  const retried = await synchronizeAccountHistory(input)
  assert.equal(retried.ok, true, "The fully persisted trade page must replay successfully after cursor storage recovers.")
  assert.deepEqual(calls.fills.map(({ fromId }) => fromId), [undefined, undefined, 2], "The symbol-wide trade page must replay from the original full-history baseline before advancing.")
  assert.equal(repositories.fills.length, 1, "The replay must remain idempotent at the execution identity.")
  assert.equal(repositories.cursors.get("BTCUSDT").lastTradeId, "1", "The trade cursor may advance after the replayed page is complete.")
})

test("fails closed when an exchange history cursor does not advance", async () => {
  const repositories = createRepositories()
  const broker = {
    getMarketMetadata: () => ({ market }),
    getOpenOrders: async () => ({ ok: true,
data: [] }),
    getCanonicalOrder: async () => ({ ok: true,
data: null }),
    getCanonicalOrderHistory: async () => ({
      ok: true,
      data: [
        createOrder({
          orderId: "10",
        }),
        createOrder({
          orderId: "10",
        }),
      ],
    }),
    getFills: async () => ({
      ok: true,
      data: [],
    }),
  }
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 2,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false, "A non-advancing exchange cursor must fail history synchronization.")
  const [error] = result.errors
  assert.match(error.cause.errors[0].message, /strictly increasing/, "A repeated exchange ID must fail the monotonic cursor guard.")
  assert.deepEqual(error.historyDiagnostics.marketsAttempted, ["BTCUSDT"], "The failed cursor scan must report the attempted market.")
  assert.equal(error.historyDiagnostics.orderPagesChecked, 1, "The repeated-ID page request must be counted.")
  assert.equal(error.historyDiagnostics.historyPagesComplete, false, "A non-advancing page must leave history incomplete.")
  assert.equal(repositories.orders.length, 0, "A page with non-advancing IDs must not persist records.")
  assert.equal(repositories.fills.length, 0, "A rejected order page must prevent fill persistence.")
})


test("scopes repeated exchange order and trade IDs independently by configured market", async () => {
  const ethAsset = new Asset({
    id: "eth",
    code: "ETH",
  })
  const ethMarket = new Market({
    venue: "binance",
    symbol: "ETHUSDT",
    baseAsset: ethAsset,
    quoteAsset,
  })
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [
      createOrder({
        orderMarket: market,
        clientOrderId: "btc-order",
      }),
      createOrder({
        orderMarket: ethMarket,
        clientOrderId: "eth-order",
      }),
    ],
    fills: [
      createFill({
        fillMarket: market,
        clientOrderId: "btc-order",
      }),
      createFill({
        fillMarket: ethMarket,
        clientOrderId: "eth-order",
      }),
    ],
    calls,
  })
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT", "ETHUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.marketsQueried, ["BTCUSDT", "ETHUSDT"])
  assert.equal(result.data.ordersPersisted, 2)
  assert.equal(result.data.fillsPersisted, 2)
  assert.deepEqual(
    repositories.fills.map(({ fill }) => fill.clientOrderId),
    ["btc-order", "eth-order"],
  )
})


test("resumes from durable per-market cursors without re-persisting prior pages", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder()],
    fills: [createFill()],
    calls,
  })
  const input = {
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  }
  const first = await synchronizeAccountHistory(input)
  const second = await synchronizeAccountHistory(input)

  assert.equal(first.ok, true, first.errors?.map((error) => error.message).join("; "))
  assert.equal(second.ok, true, second.errors?.map((error) => error.message).join("; "))
  assert.deepEqual(
    calls.orders.map(({ orderId }) => orderId),
    [0, 11, 10, 11],
  )
  assert.deepEqual(
    calls.fills.map(({ fromId }) => fromId),
    [undefined, 2, 2],
  )
  assert.equal(second.data.ordersPersisted, 1, "The saved order anchor is deliberately re-read and idempotently upserted.")
  assert.equal(second.data.fillsPersisted, 0, "An unchanged global trade cursor must not re-persist prior pages.")
  assert.equal(repositories.fills.length, 1, "Repeated synchronization must retain one canonical fill in the test adapter.")
})


test("rechecks a pending order behind the cursor and links its later offline fill", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const orders = [
    createOrder({
      executed: "0",
    }),
  ]
  const fills = []
  const broker = createPagedBroker({
    orders,
    fills,
    calls,
  })
  const input = {
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  }
  const first = await synchronizeAccountHistory(input)
  orders[0] = createOrder({
    executed: "0.1",
  })
  fills.push(createFill({
    clientOrderId: null,
  }))
  const second = await synchronizeAccountHistory(input)

  assert.equal(first.ok, true, first.errors?.map((error) => error.message).join("; "))
  assert.equal(first.data.ordersPersisted, 1)
  assert.equal(second.ok, true, second.errors?.map((error) => error.message).join("; "))
  assert.equal(second.data.ordersObserved, 1,
    "A terminal order is observed in canonical history but is no longer returned by the open-order snapshot.")
  assert.equal(second.data.fillsPersisted, 1)
  assert.equal(repositories.orders.length, 0, "The terminal order may be removed only after its broker fill quantity is reconciled.")
  assert.equal(repositories.fills[0].fill.clientOrderId, "harvester-10")
})


function assertPendingOrderAnchorRewind({ calls, repaired, repositories }) {
  assert.deepEqual(
    calls.orders.slice(3).map(({ orderId }) => orderId),
    [8, 9, 11],
    "The next scan must rewind to the oldest pending order, then continue through the saved checkpoint.",
  )
  assert.deepEqual(
    calls.fills.slice(1).map(({ fromId }) => fromId),
    [undefined, 2],
    "A later fill on the older pending order must be recovered from the symbol-wide trade cursor.",
  )
  assert.equal(repaired.data.fillsPersisted, 1,
    "The newly visible execution on the older pending order must be imported.")
  assert.equal(repositories.fills[0].fill.tradeId, "1",
    "The older pending order's execution must remain linked to its exact broker order.")
  assert.equal(repositories.fills[0].fill.clientOrderId, "harvester-8",
    "The recovered execution must retain the stored order's client-order correlation.")
}

test("rewinds the order anchor to the oldest still-pending order below the saved checkpoint", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const orders = [
    createOrder({
      orderId: "8",
      executed: "0",
    }),
    createOrder({
      orderId: "10",
    }),
  ]
  const fills = []
  const broker = createPagedBroker({
    orders,
    fills,
    calls,
  })
  const input = {
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  }

  const initial = await synchronizeAccountHistory(input)
  fills.push(createFill({
    tradeId: "1",
    orderId: "8",
    clientOrderId: null,
  }))
  const repaired = await synchronizeAccountHistory(input)

  assert.equal(initial.ok, true, "The initial scan must persist both historical orders and their order checkpoint.")
  assert.equal(repositories.cursors.get("BTCUSDT").lastOrderId, "10",
    "The initial scan must advance beyond the older still-open order.")
  assert.equal(repaired.ok, true, "A later fill on an older pending order must be recoverable without resetting the whole market cursor.")
  assertPendingOrderAnchorRewind({
    calls,
    repaired,
    repositories,
  })
})


test("links later fills to a stored order after its order cursor has advanced", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const orders = [createOrder()]
  const fills = []
  const broker = createPagedBroker({
    orders,
    fills,
    calls,
  })
  const input = {
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 1,
    requestDelayMs: 0,
    now: () => 300,
  }
  const first = await synchronizeAccountHistory(input)
  fills.push(createFill({
    clientOrderId: null,
  }))
  const second = await synchronizeAccountHistory(input)

  assert.equal(first.ok, true)
  assert.equal(second.ok, true, second.errors?.map((error) => error.message).join("; "))
  assert.deepEqual(
    calls.orders.map(({ orderId }) => orderId),
    [0, 11, 10, 11],
  )
  assert.equal(second.data.ordersObserved, 1)
  assert.equal(second.data.fillsPersisted, 1)
  assert.equal(repositories.fills[0].fill.clientOrderId, "harvester-10")
})



function createMarketFailureBroker({ calls, orderFailure, tradeFailure }) {
  function marketForSymbol(symbol) {
    return symbol === "BTCUSDT" ? market : new Market({
      venue: "binance",
      symbol,
      baseAsset: new Asset({
        id: "eth",
        code: "ETH",
      }),
      quoteAsset,
    })
  }
  return {
    getMarketMetadata: ({ symbol }) => ({ market: marketForSymbol(symbol) }),
    getOpenOrders: async () => ({ ok: true,
data: [] }),
    getCanonicalOrder: async () => ({ ok: true,
data: null }),
    getCanonicalOrderHistory: async ({ symbol, orderId }) => {
      calls.orders.push({
        symbol,
        orderId,
      })
      if (orderFailure && symbol === "BTCUSDT") {
        throw orderFailure
      }
      const orderMarket = symbol === "BTCUSDT" ? market : new Market({
        venue: "binance",
        symbol,
        baseAsset: new Asset({
          id: "eth",
          code: "ETH",
        }),
        quoteAsset,
      })
      return {
        ok: true,
        data: [createOrder({ orderMarket })],
      }
    },
    getFills: async ({ symbol, orderId, fromId }) => {
      calls.fills.push({
        symbol,
        orderId,
        fromId,
      })
      if (tradeFailure && symbol === "BTCUSDT") {
        throw tradeFailure
      }
      return {
        ok: true,
        data: [],
      }
    },
  }
}

test("continues independent markets after an order-history failure", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const orderFailure = new Error("simulated BTC order-history request failure")
  const broker = createMarketFailureBroker({
    calls,
    orderFailure,
  })
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT", "ETHUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false, "A failed market must keep the overall history result incomplete.")
  const [error] = result.errors
  const { historyDiagnostics: diagnostics } = error
  assert.equal(error.code, "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED", "The operation must expose its stable error code.")
  assert.ok(error.cause instanceof AggregateError, "The aggregate error must retain an AggregateError cause.")
  assert.equal(error.cause.errors[0], orderFailure, "The original order-history error object must remain the cause.")
  assert.deepEqual(calls.orders.map(({ symbol }) => symbol), ["BTCUSDT", "ETHUSDT"], "Every configured market must receive an order-history attempt.")
  assert.deepEqual(calls.fills.map(({ symbol }) => symbol), ["ETHUSDT"], "The failed market must skip fills while the next market continues.")
  assert.deepEqual(diagnostics.marketsAttempted, ["BTCUSDT", "ETHUSDT"], "Diagnostics must preserve every attempted market in order.")
  assert.deepEqual(diagnostics.orderMarketsQueried, ["ETHUSDT"], "Only the later market may complete order history.")
  assert.deepEqual(diagnostics.fillMarketsQueried, ["ETHUSDT"], "The later market must complete fill history.")
  assert.deepEqual(diagnostics.marketsQueried, ["ETHUSDT"], "Only fully synchronized markets may be marked queried.")
  assert.deepEqual(diagnostics.marketsFailed, ["BTCUSDT"], "The failed market must remain in diagnostics.")
  assert.equal(diagnostics.currentMarket, null, "The scan must clear its active-market marker after completion.")
  assert.equal(diagnostics.failureCount, 1, "The order failure must be counted once.")
  assert.equal(diagnostics.historyPagesComplete, false, "One failed market must keep the overall history scan incomplete.")
  assert.equal(diagnostics.failures[0].historyType, "orders", "The failure record must identify order history.")
  assert.equal(diagnostics.failures[0].failureStage, "ORDER_PAGE_FETCH", "The failure record must identify the order-page fetch stage.")
  assert.equal(diagnostics.failures[0].pageCursor, "0", "The failure record must preserve the failed order-page cursor.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastOrderId, null, "A failed market may persist a backfill marker but must not advance its order checkpoint.")
})

test("continues independent markets after a trade-history failure", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const tradeFailure = new Error("simulated BTC trade-history request failure")
  const broker = createMarketFailureBroker({
    calls,
    tradeFailure,
  })
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT", "ETHUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false, "A failed trade-history page must keep the overall result incomplete.")
  const [error] = result.errors
  const { historyDiagnostics: diagnostics } = error
  assert.ok(error.cause instanceof AggregateError, "The aggregate error must retain an AggregateError cause.")
  assert.equal(error.cause.errors[0], tradeFailure, "The original trade-history error object must remain the cause.")
  assert.deepEqual(calls.orders.map(({ symbol }) => symbol), ["BTCUSDT", "ETHUSDT"], "Both configured markets must receive an order-history attempt.")
  assert.deepEqual(calls.fills.map(({ symbol }) => symbol), ["BTCUSDT", "ETHUSDT"], "The later market must still receive a symbol-wide fill-history attempt.")
  assert.deepEqual(diagnostics.orderMarketsQueried, ["BTCUSDT", "ETHUSDT"], "Order history is reported independently from the market trade-history result.")
  assert.deepEqual(diagnostics.fillMarketsQueried, ["ETHUSDT"], "Only the later market may complete fill history.")
  assert.deepEqual(diagnostics.marketsQueried, ["ETHUSDT"], "Only fully synchronized markets may be marked queried.")
  assert.deepEqual(diagnostics.marketsFailed, ["BTCUSDT"], "The failed market must remain in diagnostics.")
  assert.equal(diagnostics.failures[0].historyType, "fills", "The failure record must identify symbol-wide fill history.")
  assert.equal(diagnostics.failures[0].failureStage, "TRADE_HISTORY_FETCH", "The failure record must identify the symbol-wide trade-history fetch stage.")
  assert.equal(diagnostics.failures[0].pageCursor, "start", "A failed initial full-history request must identify its baseline cursor.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastOrderId, "10", "A persisted canonical order page may advance its independent order checkpoint.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.lastTradeId ?? null, null, "A failed trade-history scan must not advance its independent trade checkpoint.")
  assert.equal(await repositories.orderRepository.getOldestPendingOrderId({
    providerIdentity: identity,
    environment: "testnet",
    symbol: "BTCUSDT",
  }), "10", "The retained pending order must anchor restart replay.")
})

test("does not mark final reconciliation complete when terminal-order cleanup fails", async () => {
  const repositories = createRepositories()
  let reconciliationWrites = 0
  const saveReconciliation = repositories.cursorRepository.markHistoryReconciled
  repositories.cursorRepository.markHistoryReconciled = async (input) => {
    reconciliationWrites += 1
    return saveReconciliation(input)
  }
  repositories.orderRepository.listPendingOrders = async () => [{
    id: "terminal-order-10",
    providerType: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: "testnet",
    symbol: "BTCUSDT",
    market,
    brokerOrderId: "10",
    status: "FILLED",
    executedQuantity: "0.1",
    reconciledFillQuantity: "0.1",
  }]
  repositories.orderRepository.canRemoveReconciledTerminalOrder = async () => true
  repositories.orderRepository.removeReconciledTerminalOrder = async () => {
    throw new Error("terminal order cleanup unavailable")
  }
  const broker = createPagedBroker({
    orders: [],
    fills: [],
    calls: {
      orders: [],
      fills: [],
    },
  })
  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false, "Failed terminal-order reconciliation must keep market history incomplete.")
  assert.equal(reconciliationWrites, 0, "The durable reconciliation version must not advance before terminal-order cleanup succeeds.")
  assert.equal(repositories.cursors.get("BTCUSDT")?.reconciliationVersion ?? 0, 0)
})

test("restores current broker open orders even when the all-orders history page omits them", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const openOrder = createOrder({
    orderId: "77",
    executed: "0",
    status: "OPEN",
  })
  const broker = createPagedBroker({
    orders: [openOrder],
    fills: [],
    calls,
  })
  broker.getCanonicalOrderHistory = async ({ symbol, orderId }) => {
    calls.orders.push({ symbol,
orderId })
    return { ok: true,
data: [] }
  }

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; "))
  assert.equal(repositories.orders.length, 1)
  assert.equal(repositories.orders[0].brokerOrderId, "77")
  assert.equal(repositories.orders[0].status, "OPEN")
  assert.equal(repositories.orders[0].reconciledFillQuantity, "0")
})

test("forces a deterministic full broker-history rebuild from the earliest available order and trade", async () => {
  const repositories = createRepositories()
  repositories.cursors.set("BTCUSDT", {
    lastOrderId: "999",
    lastTradeId: "5000",
    lastExecutedAt: 200,
    reconciliationVersion: 1,
  })
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder({ orderId: "10" })],
    fills: [createFill({ tradeId: "1",
orderId: "10" })],
    calls,
  })

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    forceRebuild: true,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; "))
  assert.deepEqual(repositories.rebuilds, ["BTCUSDT"], "A forced rebuild must begin a fresh staged projection for every requested market.")
  assert.equal(calls.orders[0].orderId, 0, "A forced rebuild must ignore the saved order anchor.")
  assert.equal(calls.fills[0].fromId, undefined, "A forced rebuild must fetch fills from the earliest broker-supported cursor.")
  assert.equal(repositories.cursors.get("BTCUSDT").lastTradeId, "1")
  assert.equal(repositories.cursors.get("BTCUSDT").reconciliationVersion, 1)
})
test("completes canonical history sync when the broker has no current open-order snapshot", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [],
    fills: [],
    calls,
  })
  broker.getOpenOrders = async () => {
    throw new Error("Unsupported open-order snapshots must not be called.")
  }

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    getMarketMetadata: broker.getMarketMetadata,
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    skipOpenOrdersSnapshot: true,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.openOrdersSnapshotAvailable, false)
  assert.equal(calls.orders.length, 1)
})

test("returns an empty fill page without touching persistence", async () => {
  const result = await persistMarketFillPage({
    fills: [],
  })

  assert.deepEqual(result, {
    persisted: 0,
    lastTradeId: null,
    lastExecutedAt: null,
  })
})

test("does not let progress persistence failures interrupt broker history", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [createOrder({ orderId: "10" })],
    fills: [createFill({
      tradeId: "1",
      orderId: "10",
    })],
    calls,
  })

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
    onProgress: async () => {
      throw new Error("progress persistence unavailable")
    },
  })

  assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; "))
  assert.equal(repositories.fills.length, 1)
})

test("fails closed when the current open-order snapshot is invalid", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [],
    fills: [],
    calls,
  })
  broker.getOpenOrders = async () => ({
    ok: false,
    errors: [],
  })
  broker.capabilities = {
    getStatus: () => "SUPPORTED",
  }

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].historyDiagnostics.failures[0].failureStage,
    "OPEN_ORDERS_FETCH",
  )
})

test("fails closed when canonical market metadata is missing", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [],
    fills: [],
    calls,
  })
  broker.getMarketMetadata = () => null

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].historyDiagnostics.failures[0].errorName,
    "Error",
  )
})

test("rejects a persisted trade cursor that cannot advance", async () => {
  const repositories = createRepositories()
  repositories.cursors.set("BTCUSDT", {
    lastOrderId: null,
    lastTradeId: String(Number.MAX_SAFE_INTEGER),
    lastExecutedAt: 200,
    reconciliationVersion: 1,
  })
  const calls = {
    orders: [],
    fills: [],
  }
  const broker = createPagedBroker({
    orders: [],
    fills: [],
    calls,
  })

  const result = await synchronizeAccountHistory({
    broker,
    symbols: ["BTCUSDT"],
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].historyDiagnostics.failures[0].errorName,
    "RangeError",
  )
})


function createMultiMarketHistoryFixture() {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const ethAsset = new Asset({
    id: "eth",
    code: "ETH",
  })
  const ethMarket = new Market({
    venue: "binance",
    symbol: "ETHUSDT",
    baseAsset: ethAsset,
    quoteAsset,
  })
  const orders = [
    createOrder({
      orderId: "10",
      orderMarket: market,
    }),
    createOrder({
      orderId: "20",
      orderMarket: ethMarket,
    }),
  ]
  const fills = [
    createFill({
      tradeId: "1",
      orderId: "10",
      fillMarket: market,
    }),
    createFill({
      tradeId: "2",
      orderId: "20",
      fillMarket: ethMarket,
    }),
  ]
  const broker = createPagedBroker({
    orders,
    fills,
    calls,
  })
  broker.getExchangeMarkets = async () => ({
    ok: true,
    data: [ethMarket, market],
  })
  return {
    repositories,
    calls,
    broker,
  }
}

test("discovers every broker-listed market when account history is requested without a strategy symbol list", async () => {
  const { repositories, calls, broker } = createMultiMarketHistoryFixture()
  const result = await synchronizeAccountHistory({
    broker,
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    limit: 10,
    requestDelayMs: 0,
    now: () => 300,
  })

  assert.equal(result.ok, true, result.errors?.map((error) => error.message).join("; "))
  assert.deepEqual(result.data.marketsAttempted, ["BTCUSDT", "ETHUSDT"])
  assert.deepEqual(calls.orders.map(({ symbol }) => symbol), ["BTCUSDT", "ETHUSDT"])
  assert.deepEqual(calls.fills.map(({ symbol }) => symbol), ["BTCUSDT", "ETHUSDT"])
  assert.equal(result.data.marketUniverseComplete, false)
})


test("fails safely when the broker cannot provide an account-wide market catalog", async () => {
  const repositories = createRepositories()
  const calls = {
    orders: [],
    fills: [],
  }
  const providerError = new Error("market catalog unavailable")
  const broker = createPagedBroker({
    orders: [],
    fills: [],
    calls,
  })
  broker.getExchangeMarkets = async () => ({
    ok: false,
    errors: [providerError],
  })

  const result = await synchronizeAccountHistory({
    broker,
    providerIdentity: identity,
    environment: "testnet",
    orderRepository: repositories.orderRepository,
    fillRepository: repositories.fillRepository,
    cursorRepository: repositories.cursorRepository,
    requestDelayMs: 0,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "HARVESTER_ACCOUNT_HISTORY_MARKET_CATALOG_UNAVAILABLE")
  assert.equal(result.errors[0].cause, providerError)
  assert.equal(result.data.marketUniverseComplete, false)
  assert.deepEqual(result.data.marketsAttempted, [])
  assert.deepEqual(calls.orders, [])
  assert.deepEqual(calls.fills, [])
})
