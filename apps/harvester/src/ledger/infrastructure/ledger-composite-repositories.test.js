import assert from "node:assert/strict"
import test from "node:test"
import {
  createCompositeCursorRepository,
  createCompositeExecutionRepository,
  createCompositeOrderRepository,
} from "./ledger-composite-repositories.js"

function createPendingOrder({
  id = "order-one",
  brokerOrderId = "10",
  symbol = "DOGEUSDT",
  lastSourceEventTimestamp = "2026-12-20T10:00:00.000Z",
  updatedAt = "2026-12-20T10:00:00.000Z",
  reconciledFillQuantity = "0",
  status = "NEW",
} = {}) {
  return {
    id,
    brokerOrderId,
    symbol,
    market: { id: `binance:${symbol}` },
    clientOrderId: `client-${id}`,
    side: "BUY",
    type: "LIMIT",
    status,
    price: "1",
    quantity: "5",
    executedQuantity: "0",
    remainingQuantity: "5",
    reconciledFillQuantity,
    lastSourceEventTimestamp,
    updatedAt,
  }
}

test("composite cursor chooses minimum available cursors and rejects incomplete version evidence", async () => {
  const repository = createCompositeCursorRepository({
    stores: [
      {
        name: "mongodb",
        cursorRepository: {
          get: async () => ({
            lastOrderId: "20",
            lastTradeId: "200",
            reconciliationVersion: 3,
            lastExecutedAt: 200,
          }),
        },
        positionRepository: {},
      },
      {
        name: "sqlite",
        cursorRepository: {
          get: async () => ({
            lastOrderId: null,
            lastTradeId: "180",
            reconciliationVersion: Number.NaN,
            lastExecutedAt: 180,
          }),
        },
        positionRepository: {},
      },
    ],
    orderRepository: {},
  })
  assert.deepEqual(await repository.get({ symbol: "DOGEUSDT" }), {
    lastOrderId: null,
    lastTradeId: "180",
    lastExecutedAt: 180,
    reconciliationVersion: null,
  })
})

test("composite cursor reconciliation preserves no position and resets both store groups", async () => {
  const positionCalls = []
  const cursorCalls = []
  const store = {
    name: "mongodb",
    positionRepository: {
      listPositions: async () => [],
      beginRebuild: async (input) => positionCalls.push(input),
    },
    cursorRepository: {
      beginHistoryReconciliation: async (input) => cursorCalls.push(input),
    },
  }
  const repository = createCompositeCursorRepository({
    stores: [store],
    orderRepository: {
      listPendingOrders: async () => [],
      upsertHistorical: async () => {},
    },
  })
  await repository.beginHistoryReconciliation({
    environment: "testnet",
    providerIdentity: { providerType: "binance" },
    symbol: "DOGEUSDT",
  })
  assert.equal(positionCalls.length, 1)
  assert.equal(positionCalls[0].preservedPosition, null)
  assert.equal(cursorCalls.length, 1)
  assert.equal(cursorCalls[0].symbol, "DOGEUSDT")
})

test("composite order repository validates identity and chooses the oldest available pending cursor", async () => {
  const repository = createCompositeOrderRepository({
    stores: [
      {
        name: "mongodb",
        orderRepository: {
          findByExchangeOrderIdentity: async () => "client-1",
          getOldestPendingOrderId: async () => "20",
        },
      },
      {
        name: "sqlite",
        orderRepository: {
          findByExchangeOrderIdentity: async () => "client-1",
          getOldestPendingOrderId: async () => "10",
        },
      },
    ],
  })
  assert.equal(await repository.findByExchangeOrderIdentity({ brokerOrderId: "10" }), "client-1")
  assert.equal(await repository.getOldestPendingOrderId({ symbol: "DOGEUSDT" }), "10")
  const empty = createCompositeOrderRepository({
    stores: [
      {
        name: "mongodb",
        orderRepository: { getOldestPendingOrderId: async () => null },
      },
      {
        name: "sqlite",
        orderRepository: { getOldestPendingOrderId: async () => undefined },
      },
    ],
  })
  assert.equal(await empty.getOldestPendingOrderId({}), null)
  const conflicting = createCompositeOrderRepository({
    stores: [
      {
        name: "mongodb",
        orderRepository: { findByExchangeOrderIdentity: async () => "client-1" },
      },
      {
        name: "sqlite",
        orderRepository: { findByExchangeOrderIdentity: async () => "client-2" },
      },
    ],
  })
  await assert.rejects(
    conflicting.findByExchangeOrderIdentity({ brokerOrderId: "10" }),
    /disagree on a broker order client identity/,
  )
})

test("composite order repository merges pending snapshots by source time and deterministic order", async () => {
  const newer = createPendingOrder({
    id: "newer",
    brokerOrderId: "20",
    lastSourceEventTimestamp: "2026-12-20T11:00:00.000Z",
  })
  const older = createPendingOrder({
    id: "newer",
    brokerOrderId: "20",
    lastSourceEventTimestamp: "2026-12-20T10:00:00.000Z",
  })
  const second = createPendingOrder({
    id: "second",
    brokerOrderId: "2",
    symbol: "ADAUSDT",
    lastSourceEventTimestamp: null,
    updatedAt: 1_800_000_000_000,
  })
  const third = createPendingOrder({
    id: "third",
    brokerOrderId: "2",
    symbol: "BTCUSDT",
    lastSourceEventTimestamp: null,
    updatedAt: 1_800_000_000_000,
  })
  const repository = createCompositeOrderRepository({
    stores: [
      {
        name: "mongodb",
        orderRepository: {
          listPendingOrders: async () => [older, second, third],
        },
      },
      {
        name: "sqlite",
        orderRepository: {
          listPendingOrders: async () => [newer],
        },
      },
    ],
  })
  const result = await repository.listPendingOrders({})
  assert.deepEqual(result.map((record) => record.id), ["second", "third", "newer"])
  assert.equal(
    result.find((record) => record.id === "newer").lastSourceEventTimestamp,
    newer.lastSourceEventTimestamp,
  )
})

test("composite order repository uses reconciled fill evidence and rejects divergent same-checkpoint records", async () => {
  const lessFilled = createPendingOrder({
    id: "same",
    reconciledFillQuantity: "2",
    lastSourceEventTimestamp: null,
    updatedAt: 1_800_000_000_000,
  })
  const moreFilled = {
    ...lessFilled,
    reconciledFillQuantity: "3",
  }
  const repository = createCompositeOrderRepository({
    stores: [
      {
        name: "mongodb",
        orderRepository: { listPendingOrders: async () => [lessFilled] },
      },
      {
        name: "sqlite",
        orderRepository: { listPendingOrders: async () => [moreFilled] },
      },
    ],
  })
  assert.equal((await repository.listPendingOrders({}))[0].reconciledFillQuantity, "3")
  const divergent = createCompositeOrderRepository({
    stores: [
      {
        name: "mongodb",
        orderRepository: { listPendingOrders: async () => [lessFilled] },
      },
      {
        name: "sqlite",
        orderRepository: {
          listPendingOrders: async () => [{
            ...lessFilled,
            status: "PARTIALLY_FILLED",
          }],
        },
      },
    ],
  })
  await assert.rejects(
    divergent.listPendingOrders({}),
    /disagree on an unresolved order at the same broker\/reconciliation checkpoint/,
  )
})

test("composite order removal requires every store to confirm terminal reconciliation", async () => {
  const removed = []
  const createRepository = (allowed) => ({
    canRemoveReconciledTerminalOrder: async () => allowed,
    removeReconciledTerminalOrder: async (input) => {
      removed.push(input.store)
      return true
    },
  })
  const denied = createCompositeOrderRepository({
    stores: [
      {
        name: "mongodb",
        orderRepository: createRepository(true),
      },
      {
        name: "sqlite",
        orderRepository: createRepository(false),
      },
    ],
  })
  assert.equal(await denied.canRemoveReconciledTerminalOrder({ id: "order-one" }), false)
  assert.equal(await denied.removeReconciledTerminalOrder({ id: "order-one" }), false)
  assert.deepEqual(removed, [])
  const allowed = createCompositeOrderRepository({
    stores: [
      {
        name: "mongodb",
        orderRepository: createRepository(true),
      },
      {
        name: "sqlite",
        orderRepository: createRepository(true),
      },
    ],
  })
  assert.equal(await allowed.canRemoveReconciledTerminalOrder({ id: "order-one" }), true)
  assert.deepEqual(await allowed.removeReconciledTerminalOrder({ id: "order-one" }), [true, true])
})

test("composite execution repository returns primary executions and a per-store status snapshot", async () => {
  const primary = {
    name: "mongodb",
    executionRepository: {
      listExecutions: async () => [{ id: "execution-one" }],
      getSyncStatus: async () => ({
        state: "complete",
        cursor: "20",
      }),
      saveSyncStatus: async (input) => input,
    },
  }
  const secondary = {
    name: "sqlite",
    executionRepository: {
      listExecutions: async () => [],
      getSyncStatus: async () => null,
      saveSyncStatus: async (input) => input,
    },
  }
  const repository = createCompositeExecutionRepository({
    stores: [primary, secondary],
    primary,
  })
  assert.deepEqual(await repository.listExecutions({}), [{ id: "execution-one" }])
  assert.deepEqual(await repository.getSyncStatus({}), {
    state: "complete",
    cursor: "20",
    storeStatuses: {
      mongodb: {
        state: "complete",
        cursor: "20",
      },
      sqlite: null,
    },
  })
  assert.deepEqual(await repository.saveSyncStatus({ state: "running" }), [
    { state: "running" },
    { state: "running" },
  ])
  const unavailable = createCompositeExecutionRepository({
    stores: [
      {
        name: "mongodb",
        executionRepository: { getSyncStatus: async () => null },
      },
      {
        name: "sqlite",
        executionRepository: { getSyncStatus: async () => null },
      },
    ],
    primary: {
      name: "mongodb",
      executionRepository: { listExecutions: async () => [] },
    },
  })
  assert.equal(await unavailable.getSyncStatus({}), null)
})
