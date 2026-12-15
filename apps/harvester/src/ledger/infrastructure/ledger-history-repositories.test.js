import assert from "node:assert/strict"
import { it } from "node:test"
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
    collections,
  }
}

const providerIdentity = {
  providerType: "binance",
  providerInstanceId: "binance-primary",
  accountId: "account-one",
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
