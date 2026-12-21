import assert from "node:assert/strict"
import { it } from "node:test"
import { createOrderHistoryRecord } from "../../domain/order-history/order-history-record.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"

function createFakeDatabase() {
  const collections = new Map()
  function recordsFor(collection) {
    if (!collections.has(collection)) {
      collections.set(collection, new Map())
    }
    return collections.get(collection)
  }
  return {
    async create({ collection, record }) {
      const records = recordsFor(collection)
      if (records.has(record.id)) {
        const error = new Error("Duplicate record")
        error.code = "DB_RECORD_CONFLICT"
        throw error
      }
      records.set(record.id, structuredClone(record))
      return structuredClone(record)
    },
    async readOne({ collection, id }) {
      const record = recordsFor(collection).get(id)
      return record === undefined ? null : structuredClone(record)
    },
    async readMany({ collection, query = {} }) {
      let records = [...recordsFor(collection).values()]
      for (const [field, value] of Object.entries(query.filter ?? {})) {
        records = records.filter((record) => record[field] === value)
      }
      return records.map((record) => structuredClone(record))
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
    collections,
  }
}

const providerIdentity = {
  providerType: "binance",
  providerInstanceId: "binance-primary",
  accountId: "account-one",
}

function createHistoryRecord({
  brokerOrderId = "100",
  clientOrderId = `client-${brokerOrderId}`,
  status = "NEW",
  executedQuantity = "0",
  remainingQuantity = "1",
  side = "BUY",
  eventId = "event-1",
  eventTimestamp = "2026-11-30T10:00:00.000Z",
} = {}) {
  return createOrderHistoryRecord({
    order: {
      providerInstanceId: providerIdentity.providerInstanceId,
      providerType: providerIdentity.providerType,
      accountId: providerIdentity.accountId,
      clientOrderId,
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
      brokerOrderId,
      side,
      type: "LIMIT",
      originalQuantity: "1",
      executedQuantity,
      remainingQuantity,
      status,
      createdAt: 100,
      updatedAt: 200,
    },
    sourceEvent: {
      id: eventId,
      name: "history.order_reconciled",
      source: "binance-history",
      timestamp: eventTimestamp,
    },
    environment: "testnet",
    includeUnfilled: true,
  })
}

function createOrder({
  id,
  accountId = providerIdentity.accountId,
  marketId = "binance:DOGEUSDT",
  symbol = marketId.split(":").at(-1),
  brokerOrderId,
  clientOrderId,
  status = "NEW",
}) {
  return {
    id,
    environment: "testnet",
    providerType: providerIdentity.providerType,
    providerInstanceId: providerIdentity.providerInstanceId,
    accountId,
    market: {
      id: marketId,
      symbol,
    },
    symbol,
    brokerOrderId,
    clientOrderId,
    status,
  }
}

const compactMarket = {
  id: "binance:DOGEUSDT",
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset: {
    id: "asset:DOGE",
    code: "DOGE",
  },
  quoteAsset: {
    id: "asset:USDT",
    code: "USDT",
  },
}

function createCompactFill({ tradeId, side = "BUY", quantity, quoteQuantity } = {}) {
  return {
    environment: "testnet",
    id: `binance-primary:binance:DOGEUSDT:${tradeId}`,
    tradeId,
    brokerOrderId: side === "BUY" ? "10" : "11",
    clientOrderId: `client-${side.toLowerCase()}`,
    providerType: providerIdentity.providerType,
    providerInstanceId: providerIdentity.providerInstanceId,
    accountId: providerIdentity.accountId,
    market: compactMarket,
    side,
    price: {
      amount: side === "BUY" ? "10" : "12",
      asset: compactMarket.quoteAsset,
    },
    quantity: {
      amount: quantity,
      asset: compactMarket.baseAsset,
    },
    quoteQuantity: {
      amount: quoteQuantity,
      asset: compactMarket.quoteAsset,
    },
    executedAt: Number(tradeId),
    commissions: [],
    commissionStatus: "COMPLETE",
  }
}

it("looks up an exchange order only inside its environment, account and market identity", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  await database.create({
    collection: "ledger_orders",
    record: createOrder({
      id: "other-account",
      accountId: "account-two",
      brokerOrderId: "100",
      clientOrderId: "client-other",
    }),
  })
  await database.create({
    collection: "ledger_orders",
    record: createOrder({
      id: "other-market",
      marketId: "binance:BTCUSDT",
      brokerOrderId: "100",
      clientOrderId: "client-btc",
    }),
  })
  await database.create({
    collection: "ledger_orders",
    record: createOrder({
      id: "matching-order",
      brokerOrderId: "100",
      clientOrderId: "client-doge",
    }),
  })
  const clientOrderId = await repositories.orderRepository.findByExchangeOrderIdentity({
    providerIdentity,
    environment: "testnet",
    marketId: "binance:DOGEUSDT",
    brokerOrderId: "100",
  })

  assert.equal(clientOrderId, "client-doge", "Fill-to-order correlation must match the exact broker account, environment and market.")
})

it("fails closed when an exchange order identity is ambiguous within one account and market", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  for (const id of ["order-one", "order-two"]) {
    await database.create({
      collection: "ledger_orders",
      record: createOrder({
        id,
        brokerOrderId: "100",
        clientOrderId: id,
      }),
    })
  }

  await assert.rejects(
    repositories.orderRepository.findByExchangeOrderIdentity({
      providerIdentity,
      environment: "testnet",
      marketId: "binance:DOGEUSDT",
      brokerOrderId: "100",
    }),
    (error) => error.code === "HARVESTER_ORDER_HISTORY_IDENTITY_CONFLICT",
    "Ambiguous broker order identity must not silently choose one client order ID.",
  )
})

it("returns the oldest pending exchange order for the exact market and account", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  for (const order of [
    createOrder({
      id: "filled",
      brokerOrderId: "1",
      status: "FILLED",
    }),
    createOrder({
      id: "pending-newer",
      brokerOrderId: "30",
      status: "NEW",
    }),
    createOrder({
      id: "pending-oldest",
      brokerOrderId: "12",
      status: "PARTIALLY_FILLED",
    }),
    createOrder({
      id: "other-market",
      marketId: "binance:BTCUSDT",
      brokerOrderId: "2",
    }),
  ]) {
    await database.create({
      collection: "ledger_orders",
      record: order,
    })
  }
  const oldestOrderId = await repositories.orderRepository.getOldestPendingOrderId({
    providerIdentity,
    environment: "testnet",
    symbol: "DOGEUSDT",
  })

  assert.equal(oldestOrderId, "12", "Pending-order pagination must select the oldest still-open broker order for this market.")
})

it("keeps order and trade history cursors monotonic and account-scoped", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  const cursorInput = {
    providerIdentity,
    environment: "testnet",
    symbol: "DOGEUSDT",
    updatedAt: "2026-11-30T10:00:00.000Z",
  }
  await repositories.cursorRepository.saveOrderCursor({
    ...cursorInput,
    lastOrderId: "20",
  })
  await repositories.cursorRepository.saveOrderCursor({
    ...cursorInput,
    lastOrderId: "10",
  })
  await repositories.cursorRepository.saveTradeCursor({
    ...cursorInput,
    lastTradeId: "8",
    lastExecutedAt: 1_800_000_000_000,
  })
  await repositories.cursorRepository.saveTradeCursor({
    ...cursorInput,
    lastTradeId: "4",
    lastExecutedAt: 1_700_000_000_000,
  })
  const cursor = await repositories.cursorRepository.get(cursorInput)
  const otherAccountCursor = await repositories.cursorRepository.get({
    ...cursorInput,
    providerIdentity: {
      ...providerIdentity,
      accountId: "account-two",
    },
  })

  assert.deepEqual(cursor, {
    lastOrderId: "20",
    lastTradeId: "8",
    lastExecutedAt: 1_800_000_000_000,
    reconciliationVersion: null,
  }, "Broker history cursors and execution timestamps must never move backwards on an older retry.")
  assert.deepEqual(otherAccountCursor, {
    lastOrderId: null,
    lastTradeId: null,
    lastExecutedAt: null,
    reconciliationVersion: null,
  }, "Broker history cursors must not leak across account boundaries.")
})


it("marks a completed non-destructive history backfill without changing its order anchor", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  const cursorInput = {
    providerIdentity,
    environment: "testnet",
    symbol: "DOGEUSDT",
    updatedAt: "2026-11-30T10:00:00.000Z",
  }
  await repositories.cursorRepository.saveOrderCursor({
    ...cursorInput,
    lastOrderId: "120",
  })
  await repositories.cursorRepository.markHistoryReconciled({
    ...cursorInput,
    version: 1,
  })

  assert.deepEqual(await repositories.cursorRepository.get(cursorInput), {
    lastOrderId: "120",
    lastTradeId: null,
    lastExecutedAt: null,
    reconciliationVersion: 1,
  }, "The reconciliation marker must be durable and must not delete or rewrite existing order/execution records.")
})


it("restarts only legacy cursor metadata for a full backfill and preserves Ledger business records", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  const cursorInput = {
    providerIdentity,
    environment: "live",
    symbol: "DOGEUSDT",
    updatedAt: "2026-11-30T10:00:00.000Z",
  }
  const order = createOrder({
    id: "keep-order",
    brokerOrderId: "120",
    status: "FILLED",
  })
  await database.create({
    collection: "ledger_orders",
    record: order,
  })
  await database.create({
    collection: "ledger_executions",
    record: {
      id: "keep-execution",
      tradeId: "500",
      amount: "1.25",
    },
  })
  await repositories.cursorRepository.saveOrderCursor({
    ...cursorInput,
    lastOrderId: "999",
  })
  await repositories.cursorRepository.saveTradeCursor({
    ...cursorInput,
    lastTradeId: "5000",
    lastExecutedAt: 1_800_000_000_000,
  })

  await repositories.cursorRepository.beginHistoryReconciliation(cursorInput)

  assert.deepEqual(await repositories.cursorRepository.get(cursorInput), {
    lastOrderId: null,
    lastTradeId: null,
    lastExecutedAt: null,
    reconciliationVersion: 0,
  }, "Only obsolete checkpoint metadata is reset before the one-time full replay.")
  assert.deepEqual(await database.readOne({
    collection: "ledger_orders",
    id: "keep-order",
  }), order)
  assert.deepEqual(await database.readOne({
    collection: "ledger_executions",
    id: "keep-execution",
  }), {
    id: "keep-execution",
    tradeId: "500",
    amount: "1.25",
  })
})


it("upserts historical order snapshots idempotently and merges later execution progress", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  const initial = createHistoryRecord()
  const created = await repositories.orderRepository.upsertHistorical(initial)
  const duplicate = await repositories.orderRepository.upsertHistorical(initial)
  const updated = await repositories.orderRepository.upsertHistorical(createHistoryRecord({
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.25",
    remainingQuantity: "0.75",
    eventId: "event-2",
    eventTimestamp: "2026-11-30T10:01:00.000Z",
  }))

  assert.equal(created.reconciledFillQuantity, "0")
  assert.equal(created.lastReconciledTradeId, null)
  assert.deepEqual(duplicate, created, "A duplicate source event must remain idempotent.")
  assert.equal(updated.status, "PARTIALLY_FILLED")
  assert.equal(updated.executedQuantity, "0.25")
})

it("rejects a client order ID rebound to a different broker order in the same account market", async () => {
  const repositories = createLedgerHistoryRepositories({
    database: createFakeDatabase(),
  })
  await repositories.orderRepository.upsertHistorical(createHistoryRecord({
    brokerOrderId: "100",
    clientOrderId: "reused-client-id",
  }))

  await assert.rejects(
    repositories.orderRepository.upsertHistorical(createHistoryRecord({
      brokerOrderId: "101",
      clientOrderId: "reused-client-id",
    })),
    (error) => error.code === "HARVESTER_ORDER_HISTORY_IDENTITY_CONFLICT"
      && error.context.field === "clientOrderIdConflict"
      && error.context.existingBrokerOrderId === "100"
      && error.context.incomingBrokerOrderId === "101",
    "One clientOrderId must not identify two accepted broker orders in the same account and market.",
  )
})

it("rejects invalid historical records, immutable conflicts and disappeared order records", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  await assert.rejects(
    repositories.orderRepository.upsertHistorical({ id: " " }),
    /stable record ID/,
  )

  const initial = createHistoryRecord()
  await repositories.orderRepository.upsertHistorical(initial)
  await assert.rejects(
    repositories.orderRepository.upsertHistorical(createHistoryRecord({
      side: "SELL",
      eventId: "event-conflict",
    })),
    (error) => error.code === "HARVESTER_ORDER_HISTORY_IDENTITY_CONFLICT",
  )

  const disappearingDatabase = createFakeDatabase()
  const disappearingRepositories = createLedgerHistoryRepositories({
    database: disappearingDatabase,
  })
  await disappearingRepositories.orderRepository.upsertHistorical(initial)
  disappearingDatabase.update = async () => null
  await assert.rejects(
    disappearingRepositories.orderRepository.upsertHistorical(createHistoryRecord({
      status: "PARTIALLY_FILLED",
      executedQuantity: "0.25",
      remainingQuantity: "0.75",
      eventId: "event-3",
    })),
    (error) => error.code === "HARVESTER_ORDER_HISTORY_IDENTITY_CONFLICT",
  )
})

it("recovers a concurrent historical-order create and rethrows unrelated or unresolved conflicts", async () => {
  const record = createHistoryRecord()
  const concurrentDatabase = createFakeDatabase()
  const create = concurrentDatabase.create.bind(concurrentDatabase)
  concurrentDatabase.create = async (input) => {
    await create(input)
    const error = new Error("concurrent create")
    error.code = "DB_RECORD_CONFLICT"
    throw error
  }
  const concurrentRepositories = createLedgerHistoryRepositories({
    database: concurrentDatabase,
  })
  assert.deepEqual(await concurrentRepositories.orderRepository.upsertHistorical(record), {
    ...record,
    reconciledFillQuantity: "0",
    lastReconciledTradeId: null,
  })

  const unresolvedDatabase = createFakeDatabase()
  unresolvedDatabase.create = async () => {
    const error = new Error("unresolved conflict")
    error.code = "DB_RECORD_CONFLICT"
    throw error
  }
  const unresolvedRepositories = createLedgerHistoryRepositories({
    database: unresolvedDatabase,
  })
  await assert.rejects(
    unresolvedRepositories.orderRepository.upsertHistorical(record),
    /unresolved conflict/,
  )

  const failedDatabase = createFakeDatabase()
  failedDatabase.create = async () => {
    throw new Error("database unavailable")
  }
  const failedRepositories = createLedgerHistoryRepositories({
    database: failedDatabase,
  })
  await assert.rejects(
    failedRepositories.orderRepository.upsertHistorical(record),
    /database unavailable/,
  )
})

it("returns null for absent order matches and pending orders and validates repository identity", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  assert.equal(await repositories.orderRepository.findByExchangeOrderIdentity({
    providerIdentity,
    environment: "testnet",
    marketId: "binance:DOGEUSDT",
    brokerOrderId: "missing",
  }), null)
  assert.equal(await repositories.orderRepository.getOldestPendingOrderId({
    providerIdentity,
    environment: "testnet",
    symbol: "DOGEUSDT",
  }), null)
  await assert.rejects(
    repositories.orderRepository.findByExchangeOrderIdentity({
      providerIdentity: {
        ...providerIdentity,
        accountId: "",
      },
      environment: "testnet",
      marketId: "binance:DOGEUSDT",
      brokerOrderId: "100",
    }),
    /accountId must be a non-empty string/,
  )
  await assert.rejects(
    repositories.orderRepository.getOldestPendingOrderId({
      providerIdentity,
      environment: "paper",
      symbol: "DOGEUSDT",
    }),
    /environment must be testnet or live/,
  )
  await assert.rejects(
    repositories.orderRepository.findByExchangeOrderIdentity({
      providerIdentity,
      environment: "testnet",
      marketId: "",
      brokerOrderId: "100",
    }),
    /marketId must be a non-empty string/,
  )
  await assert.rejects(
    repositories.orderRepository.findByExchangeOrderIdentity({
      providerIdentity,
      environment: "testnet",
      marketId: "binance:DOGEUSDT",
      brokerOrderId: "",
    }),
    /brokerOrderId must be a non-empty string/,
  )
})

it("validates cursor values, timestamps, reconciliation versions and database capabilities", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  const cursorInput = {
    providerIdentity,
    environment: "testnet",
    symbol: "DOGEUSDT",
    updatedAt: "2026-11-30T10:00:00.000Z",
  }
  await assert.rejects(
    repositories.cursorRepository.saveOrderCursor({
      ...cursorInput,
      lastOrderId: "not-numeric",
    }),
    /decimal digits/,
  )
  await assert.rejects(
    repositories.cursorRepository.saveOrderCursor({
      ...cursorInput,
      lastOrderId: null,
    }),
    /cannot be null/,
  )
  await assert.rejects(
    repositories.cursorRepository.saveTradeCursor({
      ...cursorInput,
      lastTradeId: "1",
      lastExecutedAt: -1,
    }),
    /non-negative safe integer/,
  )
  await assert.rejects(
    repositories.cursorRepository.saveOrderCursor({
      ...cursorInput,
      lastOrderId: "1",
      updatedAt: "not-a-date",
    }),
    /canonical UTC ISO-8601/,
  )
  await assert.rejects(
    repositories.cursorRepository.markHistoryReconciled({
      ...cursorInput,
      version: 0,
    }),
    /positive safe integer/,
  )
  assert.throws(
    () => createLedgerHistoryRepositories({ database: {} }),
    /provider-neutral database CRUD/,
  )
})

it("creates and marks an empty history cursor and fails if its checkpoint disappears", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  const cursorInput = {
    providerIdentity,
    environment: "testnet",
    symbol: "DOGEUSDT",
    updatedAt: "2026-11-30T10:00:00.000Z",
  }
  await repositories.cursorRepository.beginHistoryReconciliation(cursorInput)
  assert.deepEqual(await repositories.cursorRepository.get(cursorInput), {
    lastOrderId: null,
    lastTradeId: null,
    lastExecutedAt: null,
    reconciliationVersion: 0,
  })
  await repositories.cursorRepository.markHistoryReconciled({
    ...cursorInput,
    version: 1,
  })
  assert.equal((await repositories.cursorRepository.get(cursorInput)).reconciliationVersion, 1)

  const disappearingDatabase = createFakeDatabase()
  const disappearingRepositories = createLedgerHistoryRepositories({
    database: disappearingDatabase,
  })
  await disappearingRepositories.cursorRepository.beginHistoryReconciliation(cursorInput)
  disappearingDatabase.update = async () => null
  await assert.rejects(
    disappearingRepositories.cursorRepository.beginHistoryReconciliation(cursorInput),
    /checkpoint disappeared while starting reconciliation/,
  )
})

it("merges concurrent cursor creation without moving order or trade checkpoints backwards", async () => {
  const cursorInput = {
    providerIdentity,
    environment: "testnet",
    symbol: "DOGEUSDT",
    updatedAt: "2026-11-30T10:00:00.000Z",
  }
  const database = createFakeDatabase()
  const create = database.create.bind(database)
  database.create = async ({ collection, record }) => {
    if (collection === "ledger_history_sync_cursors") {
      await create({
        collection,
        record: {
          ...record,
          lastOrderId: "20",
          lastTradeId: "8",
          lastExecutedAt: 1_800_000_000_000,
        },
      })
      const error = new Error("concurrent cursor create")
      error.code = "DB_RECORD_CONFLICT"
      throw error
    }
    return create({
      collection,
      record,
    })
  }
  const repositories = createLedgerHistoryRepositories({ database })
  await repositories.cursorRepository.saveOrderCursor({
    ...cursorInput,
    lastOrderId: "10",
  })
  assert.deepEqual(await repositories.cursorRepository.get(cursorInput), {
    lastOrderId: "20",
    lastTradeId: "8",
    lastExecutedAt: 1_800_000_000_000,
    reconciliationVersion: null,
  })
})

it("preserves a concurrent order checkpoint when completing reconciliation", async () => {
  const cursorInput = {
    providerIdentity,
    environment: "testnet",
    symbol: "DOGEUSDT",
    updatedAt: "2026-11-30T10:00:00.000Z",
  }
  const database = createFakeDatabase()
  const create = database.create.bind(database)
  database.create = async ({ collection, record }) => {
    if (collection === "ledger_history_sync_cursors") {
      await create({
        collection,
        record: {
          ...record,
          lastOrderId: "20",
          lastTradeId: "8",
          lastExecutedAt: 1_800_000_000_000,
          reconciliationVersion: 0,
        },
      })
      const error = new Error("concurrent reconciliation marker create")
      error.code = "DB_RECORD_CONFLICT"
      throw error
    }
    return create({
      collection,
      record,
    })
  }
  const repositories = createLedgerHistoryRepositories({ database })
  await repositories.cursorRepository.markHistoryReconciled({
    ...cursorInput,
    version: 1,
  })

  assert.deepEqual(await repositories.cursorRepository.get(cursorInput), {
    lastOrderId: "20",
    lastTradeId: "8",
    lastExecutedAt: 1_800_000_000_000,
    reconciliationVersion: 1,
  }, "Completing reconciliation must never erase a checkpoint written by a concurrent sync.")
})


it("keeps only one exact-decimal market position and applies broker fill pages idempotently", async () => {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  assert.ok(
    repositories.positionRepository,
    "Ledger history persistence must expose the compact market-position repository.",
  )
  const scope = {
    providerIdentity,
    environment: "testnet",
  }
  const firstPage = {
    scope,
    market: compactMarket,
    orderId: "10",
    lastTradeId: "100",
    updatedAt: "2026-12-19T03:00:00.000Z",
    fills: [
      createCompactFill({
        tradeId: "100",
        quantity: "2",
        quoteQuantity: "20",
      }),
    ],
  }
  const first = await repositories.positionRepository.applyFillPage(firstPage)
  const second = await repositories.positionRepository.applyFillPage({
    ...firstPage,
    orderId: "11",
    lastTradeId: "101",
    fills: [
      createCompactFill({
        tradeId: "101",
        side: "SELL",
        quantity: "1",
        quoteQuantity: "12",
      }),
    ],
  })
  const replay = await repositories.positionRepository.applyFillPage(firstPage)
  const positions = await repositories.positionRepository.listPositions({ scope })

  assert.equal(first.applied, true)
  assert.equal(second.summary.remainingQuantity, "1")
  assert.equal(second.summary.realizedProfitLoss, "2")
  assert.equal(replay.applied, false, "Replaying an already-applied broker trade page must not double-count it.")
  assert.deepEqual(replay.summary, second.summary)
  assert.equal(positions.length, 1, "One account/market must have one aggregate position record.")
  assert.equal(database.collections.get("ledger_positions").size, 1)
  assert.equal(database.collections.get("ledger_executions")?.size ?? 0, 0, "Compact synchronization must not persist per-fill execution records.")
})

async function createTerminalOrderFixture() {
  const database = createFakeDatabase()
  const repositories = createLedgerHistoryRepositories({ database })
  const terminal = createHistoryRecord({
    brokerOrderId: "201",
    status: "FILLED",
    executedQuantity: "1",
    remainingQuantity: "0",
  })
  const pending = createHistoryRecord({
    brokerOrderId: "202",
    status: "PARTIALLY_FILLED",
    executedQuantity: "0.5",
    remainingQuantity: "0.5",
    eventId: "pending-order-event",
  })
  await repositories.orderRepository.upsertHistorical(terminal)
  await repositories.orderRepository.upsertHistorical(pending)
  return {
    database,
    repositories,
    terminal,
    pending,
  }
}

it("keeps terminal orders until their executed quantity is reconciled against broker fills", async () => {
  const { database, repositories, terminal } = await createTerminalOrderFixture()
  assert.equal(await repositories.orderRepository.removeReconciledTerminalOrder({
    record: terminal,
    fillsReconciled: true,
  }), false, "A terminal broker status alone must not remove an order before trade history is reconciled.")

  await repositories.orderRepository.applyFillPage({
    fills: [{
      environment: "testnet",
      providerType: providerIdentity.providerType,
      providerInstanceId: providerIdentity.providerInstanceId,
      accountId: providerIdentity.accountId,
      market: terminal.market,
      brokerOrderId: "201",
      tradeId: "1",
      quantity: { amount: "1" },
    }],
  })
  assert.notEqual(await database.readOne({
    collection: "ledger_orders",
    id: terminal.id,
  }), null, "A terminal order remains until the reconciliation operation confirms the exact fill quantity.")

  await repositories.orderRepository.removeReconciledTerminalOrder({
    record: terminal,
    fillsReconciled: true,
  })
  assert.equal(await database.readOne({
    collection: "ledger_orders",
    id: terminal.id,
  }), null)
})

it("never removes a pending order even when a caller requests terminal cleanup", async () => {
  const { database, repositories, pending } = await createTerminalOrderFixture()
  assert.equal(await repositories.orderRepository.removeReconciledTerminalOrder({
    record: pending,
    fillsReconciled: true,
  }), false)
  const storedPending = await database.readOne({
    collection: "ledger_orders",
    id: pending.id,
  })
  assert.equal(storedPending.status, pending.status)
  assert.equal(storedPending.reconciledFillQuantity, "0")
  assert.equal(storedPending.lastReconciledTradeId, null)
})
