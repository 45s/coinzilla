import assert from "node:assert/strict"
import { it } from "node:test"
import { DatabaseConflictError } from "@coinzilla/db"
import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"

function compareRecordsByField({ records, sort } = {}) {
  const [left, right] = records
  const leftValue = left[sort.field]
  const rightValue = right[sort.field]
  let comparison = 0
  if (leftValue < rightValue) {
    comparison = -1
  } else if (leftValue > rightValue) {
    comparison = 1
  }
  return sort.direction === "desc" ? -comparison : comparison
}

function createFakeDatabase() {
  const collections = new Map()
  function getCollection(name) {
    if (!collections.has(name)) {collections.set(name, new Map())}
    return collections.get(name)
  }
  return {
    collections,
    async create({ collection, record }) {
      const records = getCollection(collection)
      if (records.has(record.id)) {throw new DatabaseConflictError({ collection })}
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
        records.sort((...pair) => compareRecordsByField({
          records: pair,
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
      if (!current) {return null}
      const updated = { ...current,
...structuredClone(changes),
id }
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

it("exposes legacy execution history as read-only and never offers per-fill writes", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  const legacyRecord = {
    id: "legacy-execution",
    environment: "testnet",
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
    marketId: "binance:DOGEUSDT",
    tradeId: "10",
    executedAt: 10,
  }
  await database.create({
    collection: "ledger_executions",
    record: legacyRecord,
  })

  assert.equal(repository.upsertExecution, undefined, "The compact Ledger repository must not expose a permanent per-fill write operation.")
  assert.deepEqual(await repository.listExecutions({ scope,
direction: "asc" }), [legacyRecord])
  assert.equal(database.collections.get("ledger_executions").size, 1, "Existing legacy per-fill records must be preserved, not deleted.")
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
  await repository.saveSyncStatus({ scope,
status })
  assert.deepEqual(await repository.getSyncStatus({ scope }), status)
})

it("validates legacy execution scope and pagination and filters by market", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  const record = {
    id: "legacy-doge",
    environment: "testnet",
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
    marketId: "binance:DOGEUSDT",
    tradeId: "10",
    executedAt: 10,
  }
  await database.create({
    collection: "ledger_executions",
    record,
  })

  await assert.rejects(
    repository.listExecutions({
      scope: {
        ...scope,
        environment: "production",
      },
    }),
    /environment must be testnet or live/,
  )
  await assert.rejects(
    repository.listExecutions({
      scope,
      direction: "sideways",
    }),
    /pagination is invalid/,
  )
  await assert.rejects(
    repository.listExecutions({
      scope,
      limit: 10_001,
    }),
    /pagination is invalid/,
  )
  await assert.rejects(
    repository.listExecutions({
      scope,
      offset: -1,
    }),
    /pagination is invalid/,
  )
  assert.deepEqual(
    await repository.listExecutions({
      scope,
      marketId: "binance:DOGEUSDT",
    }),
    [record],
  )
})

it("updates an existing sync status and returns null for an unknown account", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  assert.equal(await repository.getSyncStatus({ scope }), null)

  await repository.saveSyncStatus({
    scope,
    status: {
      runId: "run-1",
      status: "running",
    },
  })
  const nextStatus = {
    runId: "run-2",
    status: "completed",
    completedAt: "2026-12-20T09:00:00.000Z",
  }
  await repository.saveSyncStatus({
    scope,
    status: nextStatus,
  })

  assert.deepEqual(await repository.getSyncStatus({ scope }), nextStatus)
})

it("recovers a concurrent sync-status insert through the update path", async () => {
  const database = createFakeDatabase()
  const repository = createLedgerExecutionRepository({ database })
  const readOne = database.readOne.bind(database)
  const create = database.create.bind(database)
  let firstRead = true
  database.readOne = async (input) => {
    if (input.collection === "ledger_sync_status" && firstRead) {
      firstRead = false
      return null
    }
    return readOne(input)
  }
  database.create = async (input) => {
    if (input.collection === "ledger_sync_status") {
      await create({
        collection: input.collection,
        record: {
          ...input.record,
          status: {
            runId: "concurrent",
            status: "running",
          },
        },
      })
      throw new DatabaseConflictError({
        collection: input.collection,
      })
    }
    return create(input)
  }
  const status = {
    runId: "run-after-race",
    status: "completed",
  }

  const saved = await repository.saveSyncStatus({
    scope,
    status,
  })

  assert.deepEqual(saved.status, status)
})
