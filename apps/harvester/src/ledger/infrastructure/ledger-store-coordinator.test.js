import { createProjectionConvergenceReader } from "./ledger-projection-convergence.js"
import assert from "node:assert/strict"
import { it } from "node:test"
import { createHash } from "node:crypto"
import { createOrderHistoryRecord } from "../../domain/order-history/order-history-record.js"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"
import { createLedgerStoreCoordinator } from "./ledger-store-coordinator.js"
import { writeToAllStores } from "./ledger-store-write-operations.js"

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
      const updated = {
        ...current,
        ...structuredClone(changes),
        id,
      }
      records.set(id, updated)
      return structuredClone(updated)
    },
    async delete({ collection, id }) {
      return recordsFor(collection).delete(id)
    },
  }
}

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

function createPendingOrderData() {
  return {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
    clientOrderId: "client-77",
    market: {
      id: "binance:DOGEUSDT",
      venue: "binance",
      symbol: "DOGEUSDT",
      baseAsset: {
        id: "doge",
        code: "DOGE",
      },
      quoteAsset: {
        id: "usdt",
        code: "USDT",
      },
    },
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
}

function createPendingOrderSnapshot({ order, eventId, timestamp } = {}) {
  return createOrderHistoryRecord({
    order,
    sourceEvent: {
      id: eventId,
      name: "order.updated",
      source: "broker-history",
      timestamp,
    },
    environment: "testnet",
    includeUnfilled: true,
  })
}

async function seedExistingMongoPosition({ database, scope, providerIdentity, market } = {}) {
  const id = createHash("sha256").update(`ledger-position:${JSON.stringify([
    "testnet",
    providerIdentity.providerType,
    providerIdentity.providerInstanceId,
    providerIdentity.accountId,
    market.id,
  ])}`).digest("hex")
  await database.create({
    collection: "ledger_positions",
    record: {
      id,
      ...scope,
      ...providerIdentity,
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
}

function createReturningStoreCoordinator({ mongoDatabase, sqliteDatabase, mongoRepositories } = {}) {
  return createLedgerStoreCoordinator({
    ledgerPersistence: {
      available: true,
      ...mongoRepositories,
      executionRepository: createLedgerExecutionRepository({
        database: mongoDatabase,
      }),
      async getStorageStatus() {
        return {
          state: "connected",
          configured: true,
          provider: "mongodb",
        }
      },
    },
    orderHistoryPersistence: {
      database: sqliteDatabase,
      databaseName: "harvester.db",
    },
    requiredStores: ["mongodb", "sqlite"],
  })
}

async function createReturningStoreFixture() {
  const mongoDatabase = createDatabase()
  const sqliteDatabase = createDatabase()
  const mongoRepositories = createLedgerHistoryRepositories({
    database: mongoDatabase,
  })
  const providerIdentity = {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  }
  const scope = {
    environment: "testnet",
    providerIdentity,
  }
  const pendingOrderData = createPendingOrderData()
  await mongoRepositories.orderRepository.upsertHistorical(createPendingOrderSnapshot({
    order: pendingOrderData,
    eventId: "event-77",
    timestamp: "2026-12-19T02:58:00.000Z",
  }))
  const { market } = pendingOrderData
  await seedExistingMongoPosition({
    database: mongoDatabase,
    scope,
    providerIdentity,
    market,
  })
  const sqliteRepositories = createLedgerHistoryRepositories({
    database: sqliteDatabase,
  })
  await sqliteRepositories.orderRepository.upsertHistorical(createPendingOrderSnapshot({
    order: pendingOrderData,
    eventId: "event-76",
    timestamp: "2026-12-19T02:57:00.000Z",
  }))
  return {
    coordinator: createReturningStoreCoordinator({
      mongoDatabase,
      sqliteDatabase,
      mongoRepositories,
    }),
    sqliteDatabase,
    sqliteRepositories,
    scope,
  }
}

async function saveStoreTradeCursor({ coordinator, storeName, scope, lastTradeId, lastExecutedAt } = {}) {
  const store = coordinator.stores.find((candidate) => candidate.name === storeName)
  await store.cursorRepository.saveTradeCursor({
    ...scope,
    symbol: "DOGEUSDT",
    lastTradeId,
    lastExecutedAt,
    updatedAt: "2026-12-19T03:00:00.000Z",
  })
}

it("uses the minimum persisted trade cursor and its timestamp when stores disagree", async () => {
  const { coordinator, scope } = await createReturningStoreFixture()
  await saveStoreTradeCursor({
    coordinator,
    storeName: "mongodb",
    scope,
    lastTradeId: "200",
    lastExecutedAt: 200,
  })
  await saveStoreTradeCursor({
    coordinator,
    storeName: "sqlite",
    scope,
    lastTradeId: "180",
    lastExecutedAt: 180,
  })

  const cursor = await coordinator.cursorRepository.get({
    ...scope,
    symbol: "DOGEUSDT",
  })

  assert.equal(cursor.lastTradeId, "180", "The shared cursor must resume from the least advanced available store.")
  assert.equal(cursor.lastExecutedAt, 180, "The timestamp must belong to the store that supplied the minimum trade cursor.")
})

it("fails closed when stores disagree on the timestamp for the same trade cursor", async () => {
  const { coordinator, scope } = await createReturningStoreFixture()
  await saveStoreTradeCursor({
    coordinator,
    storeName: "mongodb",
    scope,
    lastTradeId: "200",
    lastExecutedAt: 200,
  })
  await saveStoreTradeCursor({
    coordinator,
    storeName: "sqlite",
    scope,
    lastTradeId: "200",
    lastExecutedAt: 201,
  })

  await assert.rejects(
    coordinator.cursorRepository.get({
      ...scope,
      symbol: "DOGEUSDT",
    }),
    /disagree on the execution timestamp for the same trade cursor/,
    "A composite cursor must not select an arbitrary timestamp when equal trade IDs disagree.",
  )
})

it("fails closed when a configured store is unavailable during cursor reads", async () => {
  const { coordinator, sqliteDatabase, scope } = await createReturningStoreFixture()
  const cursorInput = {
    ...scope,
    symbol: "DOGEUSDT",
  }
  const originalReadOne = sqliteDatabase.readOne
  sqliteDatabase.readOne = async () => {
    throw new Error("temporary SQLite cursor read failure")
  }

  try {
    await assert.rejects(coordinator.cursorRepository.get(cursorInput))
  } finally {
    sqliteDatabase.readOne = originalReadOne
  }
})


async function createPartialOrderWriteFixture() {
  const providerIdentity = {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  }
  const mongoDatabase = createDatabase()
  const sqliteDatabase = createDatabase()
  const mongoRepositories = createLedgerHistoryRepositories({
    database: mongoDatabase,
  })
  const coordinator = createReturningStoreCoordinator({
    mongoDatabase,
    sqliteDatabase,
    mongoRepositories,
  })
  const order = {
    ...createPendingOrderData(),
    brokerOrderId: "78",
    clientOrderId: "client-ledger-partial-write",
  }
  const snapshot = createPendingOrderSnapshot({
    order,
    eventId: "event-ledger-partial-write",
    timestamp: "2026-12-20T09:00:00.000Z",
  })
  const originalCreate = sqliteDatabase.create
  const storeFailure = new TypeError("SQLite order persistence rejected the canonical record")
  sqliteDatabase.create = async ({ record, ...input }) => {
    if (record.id === snapshot.id) {
      throw storeFailure
    }
    return originalCreate({
      record,
      ...input,
    })
  }
  return {
    coordinator,
    sqliteDatabase,
    originalCreate,
    snapshot,
    storeFailure,
    providerIdentity,
  }
}

function assertLedgerStoreWriteFailure({ error, storeFailure } = {}) {
  assert.equal(error.code, "LEDGER_DUAL_STORE_PERSISTENCE_FAILED")
  assert.equal(error.operation, "upsertHistorical")
  assert.equal(error.cause?.name, "LedgerStoreOperationError")
  assert.equal(error.cause?.storeName, "sqlite")
  assert.equal(error.cause?.operation, "upsertHistorical")
  assert.equal(error.cause?.cause, storeFailure,
    "The original store TypeError must remain available as the cause, not be replaced by the coordinator wrapper.")
  assert.deepEqual(error.storeFailures, [{
    storeName: "sqlite",
    operation: "upsertHistorical",
    errorName: "TypeError",
    errorCode: "LEDGER_STORE_OPERATION_FAILED",
    message: storeFailure.message,
  }])
}

async function assertPartialWriteRetryConverges({ coordinator, sqliteDatabase, originalCreate, snapshot, providerIdentity } = {}) {
  const cursorInput = {
    providerIdentity,
    environment: snapshot.environment,
    symbol: snapshot.symbol,
  }
  const cursorAfterPartialWrite = await coordinator.cursorRepository.get(cursorInput)
  assert.equal(cursorAfterPartialWrite.lastOrderId, null,
    "A partial order write must not advance the shared history cursor.")

  const { stores } = coordinator
  const mongoOrders = await stores.find((store) => store.name === "mongodb")
    .orderRepository.listPendingOrders({
      providerIdentity,
      environment: snapshot.environment,
    })
  const sqliteOrders = await stores.find((store) => store.name === "sqlite")
    .orderRepository.listPendingOrders({
      providerIdentity,
      environment: snapshot.environment,
    })
  assert.equal(mongoOrders.some((record) => record.id === snapshot.id), true,
    "The successful peer write may remain and must be replay-safe.")
  assert.equal(sqliteOrders.some((record) => record.id === snapshot.id), false,
    "The failing store must not report the order as persisted.")

  sqliteDatabase.create = originalCreate
  await coordinator.orderRepository.upsertHistorical(snapshot)
  const convergence = await coordinator.getProjectionConvergence({
    providerIdentity,
    environment: snapshot.environment,
  })
  assert.equal(convergence.state, "converged",
    "Retrying the idempotent upsert must converge both stores before the caller can advance history coverage.")
  const convergedOrders = await Promise.all(stores.map((store) =>
    store.orderRepository.listPendingOrders({
      providerIdentity,
      environment: snapshot.environment,
    })))
  assert.equal(convergedOrders.every((orders) =>
    orders.some((record) => record.id === snapshot.id)), true)
}

it("identifies the failing Ledger store and converges after an idempotent retry", async () => {
  const fixture = await createPartialOrderWriteFixture()
  await assert.rejects(
    fixture.coordinator.orderRepository.upsertHistorical(fixture.snapshot),
    (error) => {
      assertLedgerStoreWriteFailure({
        error,
        storeFailure: fixture.storeFailure,
      })
      return true
    },
  )
  await assertPartialWriteRetryConverges(fixture)
})

it("writes directly to repository instances without requiring wrapper objects", async () => {
  const writes = []
  const stores = [
    {
      name: "sqlite",
      async upsertHistorical(input) {
        writes.push({
          store: "sqlite",
          input,
        })
        return "sqlite"
      },
    },
    {
      name: "mongodb",
      async upsertHistorical(input) {
        writes.push({
          store: "mongodb",
          input,
        })
        return "mongodb"
      },
    },
  ]
  const input = { id: "direct-repository-write" }

  const results = await writeToAllStores({
    stores,
    operation: "upsertHistorical",
    input,
  })

  assert.deepEqual(results, ["sqlite", "mongodb"])
  assert.deepEqual(writes.map((write) => write.store), ["sqlite", "mongodb"])
  assert.deepEqual(writes.map((write) => write.input), [input, input])
})

it("rejects a configured store that does not implement the requested persistence operation", async () => {
  await assert.rejects(
    writeToAllStores({
      stores: [{
        name: "sqlite",
        repository: {},
      }],
      operation: "upsertHistorical",
      input: {},
    }),
    (error) => {
      assert.equal(error.code, "LEDGER_DUAL_STORE_PERSISTENCE_FAILED")
      assert.equal(error.cause?.storeName, "sqlite")
      assert.equal(error.cause?.cause?.name, "TypeError")
      assert.match(error.cause?.cause?.message, /does not implement upsertHistorical/)
      return true
    },
  )
})

it("keeps the composite cursor at the minimum after a peer cursor write fails", async () => {
  const { coordinator, sqliteDatabase, scope } = await createReturningStoreFixture()
  const cursorInput = {
    ...scope,
    symbol: "DOGEUSDT",
    lastTradeId: "200",
    lastExecutedAt: 200,
    updatedAt: "2026-12-20T09:00:00.000Z",
  }
  const originalCreate = sqliteDatabase.create
  sqliteDatabase.create = async () => {
    throw new Error("temporary SQLite cursor write failure")
  }

  try {
    await assert.rejects(coordinator.cursorRepository.saveTradeCursor(cursorInput))
  } finally {
    sqliteDatabase.create = originalCreate
  }

  const mongoStore = coordinator.stores.find((store) => store.name === "mongodb")
  const mongoCursor = await mongoStore.cursorRepository.get(cursorInput)
  assert.equal(mongoCursor.lastTradeId, "200", "The healthy peer may retain its successful idempotent write.")
  const compositeCursor = await coordinator.cursorRepository.get(cursorInput)
  assert.equal(compositeCursor.lastTradeId, null, "A missing peer cursor must keep the shared checkpoint at the replay origin.")
  assert.equal(compositeCursor.lastExecutedAt, null, "The shared timestamp must not advance beyond the lagging peer.")
})

it("copies an existing position into a returning store before an unverified rebuild is finalized", async () => {
  const { coordinator, sqliteRepositories, scope } = await createReturningStoreFixture()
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
    mongodb: {
      positions: 1,
      pendingOrders: 1,
    },
    sqlite: {
      positions: 1,
      pendingOrders: 1,
    },
  })
  const sqliteOrders = await sqliteRepositories.orderRepository.listPendingOrders({ ...scope })
  assert.equal(sqliteOrders.length, 1, "A returning store must receive unresolved orders before the rebuild checkpoint is reset.")
  const [restoredPendingOrder] = sqliteOrders
  assert.equal(restoredPendingOrder.lastSourceEventId, "event-77", "The newest broker order snapshot must win when stores previously diverged.")
  const sqlitePositions = await sqliteRepositories.positionRepository.listPositions({ scope })
  assert.equal(sqlitePositions[0].summary.totalBoughtQuantity, "5", "A returning/lagging store must be seeded from the most advanced consistent projection before rebuilding.")
})

it("reports divergent projections and the explicit single-store state", async () => {
  const fixture = await createReturningStoreFixture()
  await seedExistingMongoPosition({
    database: fixture.sqliteDatabase,
    scope: fixture.scope,
    providerIdentity: fixture.scope.providerIdentity,
    market: createPendingOrderData().market,
  })
  const [sqlitePosition] = await fixture.sqliteRepositories.positionRepository.listPositions({
    scope: fixture.scope,
  })
  await fixture.sqliteDatabase.update({
    collection: "ledger_positions",
    id: sqlitePosition.id,
    changes: {
      summary: {
        ...sqlitePosition.summary,
        remainingQuantity: "4",
      },
    },
  })

  const divergent = await fixture.coordinator.getProjectionConvergence(fixture.scope)
  assert.equal(divergent.state, "diverged")

  const mongoDatabase = createDatabase()
  const mongoRepositories = createLedgerHistoryRepositories({
    database: mongoDatabase,
  })
  const singleStore = createLedgerStoreCoordinator({
    ledgerPersistence: {
      available: true,
      ...mongoRepositories,
      executionRepository: createLedgerExecutionRepository({
        database: mongoDatabase,
      }),
    },
    requiredStores: ["mongodb"],
  })
  const single = await singleStore.getProjectionConvergence(fixture.scope)
  assert.equal(single.state, "single_store")
})


it("reports malformed projection identifiers explicitly instead of throwing a localeCompare TypeError", async () => {
  const reader = createProjectionConvergenceReader({
    stores: [
      {
        name: "mongodb",
        positionRepository: {
          listPositions: async () => [{
            marketId: 1,
            summary: {},
          }],
        },
        orderRepository: {
          listPendingOrders: async () => [],
        },
      },
      {
        name: "sqlite",
        positionRepository: {
          listPositions: async () => [{
            marketId: 2,
            summary: {},
          }],
        },
        orderRepository: {
          listPendingOrders: async () => [],
        },
      },
    ],
  })

  await assert.rejects(
    reader({
      providerIdentity: {
        providerType: "binance",
        providerInstanceId: "test",
        accountId: "account",
      },
      environment: "testnet",
    }),
    (error) => {
      assert.equal(error.name, "LedgerProjectionRecordError")
      assert.equal(error.code, "LEDGER_PROJECTION_RECORD_INVALID")
      assert.equal(error.context.storeName, "mongodb")
      assert.equal(error.context.field, "marketId")
      return true
    },
  )
})



it("normalizes multi-record position and pending projections before reporting a single store", async () => {
  const store = {
    name: "sqlite",
    positionRepository: {
      async listPositions() {
        return [
          { marketId: "z-market" },
          { marketId: "a-market" },
          { marketId: "m-market" },
        ]
      },
    },
    orderRepository: {
      async listPendingOrders() {
        return [
          { id: "z-order" },
          { id: "a-order" },
          { id: "m-order" },
        ]
      },
    },
  }
  const readProjection = createProjectionConvergenceReader({ stores: [store] })

  const result = await readProjection({
    providerIdentity: { providerType: "binance" },
    environment: "testnet",
  })

  assert.equal(result.state, "single_store")
  assert.deepEqual(result.stores.sqlite, {
    positions: 3,
    pendingOrders: 3,
  })
})

it("preserves fallback diagnostics when a store throws a non-Error value", async () => {
  await assert.rejects(
    writeToAllStores({
      stores: [{
        repository: {
          async upsertHistorical() {
            throw Object.freeze({ reason: "non-error store failure" })
          },
        },
      }],
      operation: "upsertHistorical",
      input: {},
    }),
    (error) => {
      assert.equal(error.code, "LEDGER_DUAL_STORE_PERSISTENCE_FAILED")
      assert.equal(error.cause?.name, "LedgerStoreOperationError")
      assert.equal(error.cause?.storeName, "unknown")
      assert.deepEqual(error.storeFailures, [{
        storeName: "unknown",
        operation: "upsertHistorical",
        errorName: "LedgerStoreOperationError",
        errorCode: "LEDGER_STORE_OPERATION_FAILED",
        message: "Ledger store unknown failed upsertHistorical",
      }])
      return true
    },
  )
})
