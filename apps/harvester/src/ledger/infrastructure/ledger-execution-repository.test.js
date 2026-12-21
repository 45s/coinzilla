import assert from "node:assert/strict"
import { it } from "node:test"
import { DatabaseConflictError } from "@coinzilla/db"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"

const baseAsset = new Asset({
  id: "asset:DOGE",
  code: "DOGE",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

function createFill({ tradeId = "1", quantity = "2", quoteQuantity = "20", accountId = "account-one" } = {}) {
  return new Fill({
    tradeId,
    brokerOrderId: ["order-", tradeId].join(""),
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId,
    market,
    side: "BUY",
    price: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: quoteAsset,
    }),
    executedAt: Number(tradeId),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function compareRecords({ items, sort }) {
  const [left, right] = items
  let comparison = 0
  if (left[sort.field] < right[sort.field]) {
    comparison = -1
  } else if (left[sort.field] > right[sort.field]) {
    comparison = 1
  }
  return sort.direction === "desc" ? -comparison : comparison
}

function createFakeDatabase() {
  const collections = new Map()
  function getCollection(name) {
    if (!collections.has(name)) {
      collections.set(name, new Map())
    }
    return collections.get(name)
  }
  return {
    collections,
    async create({ collection, record }) {
      const records = getCollection(collection)
      if (records.has(record.id)) {
        throw new DatabaseConflictError({
          collection,
        })
      }
      records.set(record.id, structuredClone(record))
      return structuredClone(record)
    },
    async readOne({ collection, id }) {
      const record = getCollection(collection).get(id)
      return record === undefined ? null : structuredClone(record)
    },
    async readMany({ collection, query = {} }) {
      let records = [...getCollection(collection).values()]
      for (const [field, value] of Object.entries(query.filter ?? {})) {
        records = records.filter((record) => record[field] === value)
      }
      for (const sort of [...(query.sort ?? [])].reverse()) {
        records.sort((...items) => compareRecords({
          items,
          sort,
        }))
      }
      const offset = query.offset ?? 0
      return records.slice(offset, query.limit === undefined ? undefined : offset + query.limit)
        .map((record) => structuredClone(record))
    },
    async update({ collection, id, changes }) {
      const records = getCollection(collection)
      const current = records.get(id)
      if (current === undefined) {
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
  }
}

const scope = Object.freeze({
  environment: "testnet",
  providerIdentity: Object.freeze({
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  }),
})

it("persists canonical execution facts with complete market and account provenance", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  const result = await repository.upsertExecution({
    fill: createFill(),
    environment: scope.environment,
  })

  assert.equal(result.inserted, true, "The first observed broker execution must be persisted as a new immutable Ledger record.")
  assert.equal(result.record.environment, "testnet", "Execution persistence must retain the trading environment.")
  assert.equal(result.record.accountId, "account-one", "Execution persistence must retain broker account identity.")
  assert.equal(result.record.market.id, market.id, "Execution persistence must retain canonical market and asset identity.")
  assert.equal(result.record.quoteQuantity.amount, "20", "Execution persistence must retain the exact broker-reported quote notional.")
})

it("treats an identical repeated broker execution as an idempotent duplicate", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  const fill = createFill()
  const first = await repository.upsertExecution({
    fill,
    environment: "testnet",
  })
  const second = await repository.upsertExecution({
    fill,
    environment: "testnet",
  })

  assert.equal(first.inserted, true, "The first execution occurrence must create the canonical record.")
  assert.equal(second.inserted, false, "A repeated synchronization must recognize an identical execution and do nothing.")
  assert.equal(database.collections.get("ledger_executions").size, 1, "Idempotent synchronization must retain exactly one record per broker execution.")
})

it("rejects a conflicting immutable execution instead of overwriting broker history", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  await repository.upsertExecution({
    fill: createFill({ quantity: "2" }),
    environment: "testnet",
  })

  await assert.rejects(
    repository.upsertExecution({
      fill: createFill({ quantity: "3" }),
      environment: "testnet",
    }),
    (error) => error.code === "HARVESTER_LEDGER_EXECUTION_IDENTITY_CONFLICT",
    "The same scoped broker execution identity must never be rewritten with different immutable quantity or value facts.",
  )
})

it("isolates equal execution IDs across accounts and environments", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  await repository.upsertExecution({
    fill: createFill({ accountId: "account-one" }),
    environment: "testnet",
  })
  await repository.upsertExecution({
    fill: createFill({ accountId: "account-two" }),
    environment: "testnet",
  })
  await repository.upsertExecution({
    fill: createFill({ accountId: "account-one" }),
    environment: "live",
  })

  assert.equal(database.collections.get("ledger_executions").size, 3, "Execution identity must include account and environment so unrelated histories never collide.")
})

it("lists executions only inside the requested account scope in deterministic order", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  await repository.upsertExecution({
    fill: createFill({ tradeId: "2" }),
    environment: "testnet",
  })
  await repository.upsertExecution({
    fill: createFill({ tradeId: "1" }),
    environment: "testnet",
  })
  await repository.upsertExecution({
    fill: createFill({
      tradeId: "3",
      accountId: "account-two",
    }),
    environment: "testnet",
  })
  const executions = await repository.listExecutions({
    scope,
    direction: "asc",
  })

  assert.deepEqual(executions.map((execution) => execution.tradeId), ["1", "2"], "Ledger execution queries must be scoped and chronologically stable.")
})

it("persists and retrieves the latest synchronization status for one account scope", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  const status = Object.freeze({
    runId: "run-1",
    status: "completed",
    startedAt: "2026-11-30T10:00:00.000Z",
    completedAt: "2026-11-30T10:01:00.000Z",
  })
  await repository.saveSyncStatus({
    scope,
    status,
  })
  const result = await repository.getSyncStatus({ scope })

  assert.deepEqual(result, status, "The latest synchronization outcome must survive repository reads for the same account and environment.")
})


it("adds a stable canonical-ID tie-breaker to same-timestamp execution pages", async () => {
  const database = createFakeDatabase()
  const originalReadMany = database.readMany.bind(database)
  let observedSort
  database.readMany = async (input) => {
    observedSort = input.query.sort
    return originalReadMany(input)
  }
  const repository = createLedgerExecutionRepository({ database })
  await repository.upsertExecution({
    fill: createFill({ tradeId: "10" }),
    environment: "testnet",
  })
  await repository.upsertExecution({
    fill: createFill({ tradeId: "9" }),
    environment: "testnet",
  })

  await repository.listExecutions({
    scope,
    direction: "asc",
    limit: 1,
    offset: 0,
  })

  assert.deepEqual(observedSort, [
    {
      field: "executedAt",
      direction: "asc",
    },
    {
      field: "id",
      direction: "asc",
    },
  ], "Paginated equal-timestamp records must use a stable canonical-ID secondary sort so page boundaries cannot skip or repeat executions.")
})
