import assert from "node:assert/strict"
import { it } from "node:test"
import { createHash } from "node:crypto"
import { createOrderHistoryRecord } from "../../domain/order-history/order-history-record.js"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"
import { createLedgerStoreCoordinator } from "./ledger-store-coordinator.js"

function createDatabase() {
  const collections = new Map()
  function recordsFor(collection) {
    if (!collections.has(collection)) {
      collections.set(collection, new Map())
    }
    return collections.get(collection)
  }
  return {
    state: "connected",
    async create({ collection, record }) {
      const records = recordsFor(collection)
      if (records.has(record.id)) {
        const error = new Error("record conflict")
        error.code = "DB_RECORD_CONFLICT"
        throw error
      }
      records.set(record.id, structuredClone(record))
      return structuredClone(record)
    },
    async readOne({ collection, id }) {
      return structuredClone(recordsFor(collection).get(id) ?? null)
    },
    async readMany({ collection }) {
      return [...recordsFor(collection).values()].map((record) => structuredClone(record))
    },
    async update({ collection, id, changes }) {
      const records = recordsFor(collection)
      const current = records.get(id)
      if (!current) {
        return null
      }
      const updated = { ...current,
...structuredClone(changes),
id }
      records.set(id, updated)
      return structuredClone(updated)
    },
    async delete({ collection, id }) {
      return recordsFor(collection).delete(id)
    },
  }
}

function createMongoPositionRepository() {
  return {
    async applyFillPage() {},
    async beginRebuild() {},
    async completeRebuild() {},
    async listPositions() {
      return []
    },
  }
}

function createMongoOrderRepository() {
  return {
    async upsertHistorical() {},
    async findByExchangeOrderIdentity() {
      return null
    },
    async getOldestPendingOrderId() {
      return null
    },
    async listPendingOrders() {
      return []
    },
    async applyFillPage() {
      return {
        ordersUpdated: 0,
        fillsReconciled: 0,
      }
    },
    async canRemoveReconciledTerminalOrder() {
      return true
    },
    async removeReconciledTerminalOrder() {},
  }
}

function createMongoCursorRepository() {
  return {
    async get() {
      return {
        lastOrderId: null,
        lastTradeId: null,
        lastExecutedAt: null,
        reconciliationVersion: null,
      }
    },
    async saveOrderCursor() {},
    async saveTradeCursor() {},
    async beginHistoryReconciliation() {},
    async markHistoryReconciled() {},
  }
}

function createMongoExecutionRepository() {
  return {
    async listExecutions() {
      return []
    },
    async saveSyncStatus() {},
    async getSyncStatus() {
      return null
    },
  }
}

function createDualStoreCoordinatorFixture() {
  const database = createDatabase()
  const mongoPositionRepository = createMongoPositionRepository()
  const pendingOrderData = {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
    clientOrderId: "client-77",
    market,
    symbol: "DOGEUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "NEW",
    quantity: "5",
    originalQuantity: "5",
    executedQuantity: "0",
    remainingQuantity: "5",
    brokerOrderId: "77",
    createdAt: Date.parse("2026-12-19T02:56:00.000Z"),
  }
  const pendingOrder = createOrderHistoryRecord({
    order: pendingOrderData,
    sourceEvent: {
      id: "event-77",
      name: "order.updated",
      source: "broker-history",
      timestamp: "2026-12-19T02:58:00.000Z",
    },
    environment: "testnet",
    includeUnfilled: true,
  })
  const stalePendingOrder = createOrderHistoryRecord({
    order: pendingOrderData,
    sourceEvent: {
      id: "event-76",
      name: "order.updated",
      source: "broker-history",
      timestamp: "2026-12-19T02:57:00.000Z",
    },
    environment: "testnet",
    includeUnfilled: true,
  })
  await mongoRepositories.orderRepository.upsertHistorical({ record: pendingOrder })
  const sqliteRepositories = createLedgerHistoryRepositories({ database: sqliteDatabase })
  await sqliteRepositories.orderRepository.upsertHistorical({ record: stalePendingOrder })
  const sqliteId = id
  await sqliteDatabase.create({
    collection: "ledger_positions",
    record: {
      id: sqliteId,
      environment: "testnet",
      providerType: "binance",
      providerInstanceId: "binance-primary",
      accountId: "account-one",
      market,
      marketId: market.id,
      symbol: market.symbol,
      summary: {
        totalBoughtQuantity: "4",
        totalBoughtValue: "40",
        remainingQuantity: "4",
        remainingCostBasis: "40",
      },
      lastOrderId: "19",
      lastTradeId: "190",
      lastExecutedAt: 190,
      coverage: {
        status: "available_history_only",
        complete: false,
        retentionVerified: false,
        reason: "SQLite projection is behind the broker checkpoint.",
      },
      projectionVersion: 1,
      updatedAt: "2026-12-19T02:59:00.000Z",
    },
  })
  const coordinator = createLedgerStoreCoordinator({
    ledgerPersistence: {
      available: true,
      positionRepository: mongoPositionRepository,
      orderRepository: createMongoOrderRepository(),
      cursorRepository: createMongoCursorRepository(),
      executionRepository: createMongoExecutionRepository(),
      async getStorageStatus() {
        return {
          state: "connected",
          configured: true,
          provider: "mongodb",
        }
      },
    },
    orderHistoryPersistence: {
      database,
      databaseName: "harvester.db",
    },
    requiredStores: ["mongodb", "sqlite"],
  })
  return {
    coordinator,
    mongoPositionRepository,
  }
}

it("composes independent MongoDB and SQLite repositories and exposes their convergence", async () => {
  const { coordinator, mongoPositionRepository } = createDualStoreCoordinatorFixture()
  assert.equal(coordinator.available, true)
  assert.equal(coordinator.stores.length, 2)
  assert.equal(coordinator.positionRepositories.length, 2)
  assert.equal(coordinator.positionRepository, mongoPositionRepository)
  assert.equal((await coordinator.getProjectionConvergence({
    providerIdentity: {
      providerType: "binance",
      providerInstanceId: "binance-primary",
      accountId: "account-one",
    },
    environment: "testnet",
  })).state, "converged")
  const storageStatus = await coordinator.getStorageStatus()
  assert.equal(storageStatus.stores.mongodb.state, "connected")
  assert.equal(storageStatus.stores.sqlite.state, "connected")
})

it("keeps an available store operational and reports a missing required store as degraded", async () => {
  const coordinator = createLedgerStoreCoordinator({
    ledgerPersistence: {
      available: true,
      positionRepository: {},
      orderRepository: {},
      cursorRepository: {},
      executionRepository: {},
    },
    requiredStores: ["mongodb", "sqlite"],
  })
  assert.equal(coordinator.available, true, "An available configured store must continue serving broker-history restoration.")
  assert.equal(coordinator.code, "LEDGER_REQUIRED_STORE_UNAVAILABLE")
  assert.deepEqual(coordinator.stores.map((store) => store.name), ["mongodb"])
  assert.deepEqual(coordinator.missingRequiredStores, ["sqlite"])
  const storageStatus = await coordinator.getStorageStatus()
  assert.equal(storageStatus.state, "degraded")
  assert.equal(storageStatus.stores.sqlite.state, "unavailable")
  assert.equal(storageStatus.stores.sqlite.configured, true)
})

it("supports MongoDB Ledger independently when local SQLite Trading History is disabled", () => {
  const coordinator = createLedgerStoreCoordinator({
    ledgerPersistence: {
      available: true,
      positionRepository: {},
      orderRepository: {},
      cursorRepository: {},
      executionRepository: {},
    },
    requiredStores: ["mongodb"],
  })
  assert.equal(coordinator.available, true)
  assert.deepEqual(coordinator.stores.map((store) => store.name), ["mongodb"])
})

it("supports local SQLite Trading History independently when MongoDB Ledger is disabled", () => {
  const coordinator = createLedgerStoreCoordinator({
    orderHistoryPersistence: {
      database: createDatabase(),
      databaseName: "harvester.db",
    },
    requiredStores: ["sqlite"],
  })
  assert.equal(coordinator.available, true)
  assert.deepEqual(coordinator.stores.map((store) => store.name), ["sqlite"])
})

it("copies an existing position into a returning store before an unverified rebuild is finalized", async () => {
  const mongoDatabase = createDatabase()
  const sqliteDatabase = createDatabase()
  const mongoRepositories = createLedgerHistoryRepositories({ database: mongoDatabase })
  const providerIdentity = {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  }
  const scope = { environment: "testnet", providerIdentity }
  const market = {
    id: "binance:DOGEUSDT",
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAsset: { id: "doge", code: "DOGE" },
    quoteAsset: { id: "usdt", code: "USDT" },
  }
  const id = createHash("sha256").update(`ledger-position:${JSON.stringify([
    "testnet", "binance", "binance-primary", "account-one", market.id,
  ])}`).digest("hex")
  await mongoDatabase.create({
    collection: "ledger_positions",
    record: {
      id,
      ...scope,
      providerType: providerIdentity.providerType,
      providerInstanceId: providerIdentity.providerInstanceId,
      accountId: providerIdentity.accountId,
      market,
      marketId: market.id,
      symbol: market.symbol,
      summary: {
        totalBoughtQuantity: "5",
        totalBoughtValue: "50",
        remainingQuantity: "5",
        remainingCostBasis: "50",
      },
      lastOrderId: "20",
      lastTradeId: "200",
      lastExecutedAt: 200,
      coverage: {
        status: "available_history_only",
        complete: false,
        retentionVerified: false,
        reason: "Previous broker history coverage is not verifiable.",
      },
      projectionVersion: 1,
      updatedAt: "2026-12-19T03:00:00.000Z",
    },
  })
  const coordinator = createLedgerStoreCoordinator({
    ledgerPersistence: {
      available: true,
      ...mongoRepositories,
      executionRepository: createLedgerExecutionRepository({ database: mongoDatabase }),
      async getStorageStatus() {
        return { state: "connected", configured: true, provider: "mongodb" }
      },
    },
    orderHistoryPersistence: { database: sqliteDatabase, databaseName: "harvester.db" },
    requiredStores: ["mongodb", "sqlite"],
  })
  await coordinator.cursorRepository.beginHistoryReconciliation({
    ...scope,
    symbol: "DOGEUSDT",
    updatedAt: "2026-12-19T03:01:00.000Z",
  })
  await coordinator.cursorRepository.markHistoryReconciled({
    ...scope,
    symbol: "DOGEUSDT",
    updatedAt: "2026-12-19T03:02:00.000Z",
  })
  const convergence = await coordinator.getProjectionConvergence(scope)
  assert.equal(convergence.state, "converged")
  assert.deepEqual(convergence.stores, {
    mongodb: { positions: 1, pendingOrders: 1 },
    sqlite: { positions: 1, pendingOrders: 1 },
  })
  assert.equal(sqliteDatabase.collections.get("ledger_orders").size, 1, "A returning store must receive unresolved orders before the rebuild checkpoint is reset.")
  const restoredPendingOrder = sqliteDatabase.collections.get("ledger_orders").get(pendingOrder.id)
  assert.equal(restoredPendingOrder.lastSourceEventId, "event-77", "The newest broker order snapshot must win when stores previously diverged.")
  const sqlitePositions = await coordinator.stores.find((store) => store.name === "sqlite").positionRepository.listPositions({ scope })
  assert.equal(sqlitePositions[0].summary.totalBoughtQuantity, "5", "A returning/lagging store must be seeded from the most advanced consistent projection before rebuilding.")
})
