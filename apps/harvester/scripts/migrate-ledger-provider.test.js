import assert from "node:assert/strict"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDatabase, createSqliteProvider } from "@coinzilla/db"
import { it } from "node:test"
import {
  LEDGER_PROVIDER_MIGRATION_COLLECTIONS,
  createVerifiedSqliteSourceBackup,
  migrateLedgerProvider,
  parseLedgerProviderMigrationArguments,
} from "./migrate-ledger-provider.js"

function createDatabaseDouble(...args) {
  const [initial = {}, onCreate] = args
  const records = new Map()
  for (const [collection, values] of Object.entries(initial)) {
    for (const value of values) {
      records.set(`${collection}:${value.id}`, structuredClone(value))
    }
  }
  return {
    async readMany({ collection, query = {} }) {
      const values = [...records.entries()]
        .filter(([key]) => key.startsWith(`${collection}:`))
        .map(([, value]) => structuredClone(value))
        .sort((...sortArguments) => {
          const [left, right] = sortArguments
          if (left.id < right.id) {
            return -1
          }
          if (left.id > right.id) {
            return 1
          }
          return 0
        })
      const offset = query.offset ?? 0
      return values.slice(offset, offset + (query.limit ?? values.length))
    },
    async readOne({ collection, id }) {
      const value = records.get(`${collection}:${id}`)
      return value ? structuredClone(value) : null
    },
    async create({ collection, record }) {
      const key = `${collection}:${record.id}`
      if (records.has(key)) {
        const error = new Error("duplicate")
        error.code = "DB_RECORD_CONFLICT"
        throw error
      }
      records.set(key, structuredClone(record))
      await onCreate?.({ collection,
record })
      return structuredClone(record)
    },
    replace({ collection, record }) {
      records.set(`${collection}:${record.id}`, structuredClone(record))
    },
  }
}

it("copies Ledger records without changing IDs or exact decimal strings and verifies every collection", async () => {
  const source = createDatabaseDouble({
    ledger_executions: [{
      id: "execution-stable-id",
      price: { amount: "0.0000012300",
asset: "USDT" },
      quantity: { amount: "123.45000000",
asset: "DOGE" },
    }],
    ledger_history_sync_cursors: [{
      id: "cursor-stable-id",
      lastTradeId: "9007199254740993",
    }],
  })
  const target = createDatabaseDouble()
  const result = await migrateLedgerProvider({
    sourceDatabase: source,
    targetDatabase: target,
  })

  assert.equal(result.complete, true)
  assert.equal(result.collections.length, LEDGER_PROVIDER_MIGRATION_COLLECTIONS.length)
  assert.equal(result.collections.find((entry) => entry.collection === "ledger_executions").inserted, 1)
  assert.equal(result.collections.find((entry) => entry.collection === "ledger_history_sync_cursors").inserted, 1)
  assert.deepEqual(await target.readOne({
    collection: "ledger_executions",
    id: "execution-stable-id",
  }), {
    id: "execution-stable-id",
    price: { amount: "0.0000012300",
asset: "USDT" },
    quantity: { amount: "123.45000000",
asset: "DOGE" },
  })
})

it("resumes an interrupted copy by accepting only identical pre-existing target records", async () => {
  const source = createDatabaseDouble({
    ledger_orders: [{ id: "order-1",
executedQuantity: "1.00000000" }],
  })
  const target = createDatabaseDouble({
    ledger_orders: [{ id: "order-1",
executedQuantity: "1.00000000" }],
  })
  const result = await migrateLedgerProvider({
    sourceDatabase: source,
    targetDatabase: target,
    collections: ["ledger_orders"],
  })
  assert.equal(result.collections[0].inserted, 0)
  assert.equal(result.collections[0].alreadyPresent, 1)
})

it("rejects a conflicting target record with the same identity", async () => {
  const source = createDatabaseDouble({
    ledger_executions: [{ id: "execution-1",
quantity: "2.00" }],
  })
  const target = createDatabaseDouble({
    ledger_executions: [{ id: "execution-1",
quantity: "2.01" }],
  })
  await assert.rejects(
    () => migrateLedgerProvider({
      sourceDatabase: source,
      targetDatabase: target,
      collections: ["ledger_executions"],
    }),
    (error) => error.code === "LEDGER_PROVIDER_MIGRATION_IDENTITY_CONFLICT",
  )
})

it("rejects target-only data instead of silently mixing provider histories", async () => {
  const source = createDatabaseDouble()
  const target = createDatabaseDouble({
    ledger_orders: [{ id: "target-only",
status: "OPEN" }],
  })
  await assert.rejects(
    () => migrateLedgerProvider({
      sourceDatabase: source,
      targetDatabase: target,
      collections: ["ledger_orders"],
    }),
    (error) => error.code === "LEDGER_PROVIDER_MIGRATION_INTEGRITY_MISMATCH",
  )
})

it("requires an explicit environment and offline confirmation for CLI migration", () => {
  assert.deepEqual(parseLedgerProviderMigrationArguments([
    "--from", "mongodb",
    "--to", "sqlite",
    "--environment", "testnet",
    "--confirm-offline",
    "--confirm-source-backup",
  ]), {
    sourceProvider: "mongodb",
    targetProvider: "sqlite",
    environment: "testnet",
  })
  assert.throws(
    () => parseLedgerProviderMigrationArguments([
      "--from", "mongodb", "--to", "sqlite", "--environment", "live", "--confirm-source-backup",
    ]),
    /--confirm-offline/,
  )
  assert.throws(
    () => parseLedgerProviderMigrationArguments([
      "--from", "mongodb", "--to", "sqlite", "--environment", "live", "--confirm-offline",
    ]),
    /--confirm-source-backup/,
  )
  assert.throws(
    () => parseLedgerProviderMigrationArguments([
      "--from", "mongodb", "--to", "sqlite", "--environment", "production", "--confirm-offline", "--confirm-source-backup",
    ]),
    /testnet or live/,
  )
})

it("creates and integrity-checks a SQLite source backup before provider migration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harvester-ledger-migration-backup-"))
  const filename = join(directory, "ledger.db")
  const source = createDatabase({
    provider: createSqliteProvider({ filename,
timeout: 5_000 }),
  })
  try {
    await source.connect()
    await source.create({
      collection: "ledger_executions",
      record: {
        id: "execution-backup-1",
        price: "0.0000012300",
      },
    })
    await source.close()

    const backupFilename = await createVerifiedSqliteSourceBackup({ filename })
    assert.equal((await stat(backupFilename)).isFile(), true)
    const backup = createDatabase({
      provider: createSqliteProvider({ filename: backupFilename,
timeout: 5_000 }),
    })
    await backup.connect()
    try {
      assert.deepEqual(await backup.readOne({
        collection: "ledger_executions",
        id: "execution-backup-1",
      }), {
        id: "execution-backup-1",
        price: "0.0000012300",
      })
    } finally {
      await backup.close()
    }
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})

it("detects source mutation across collections during the copy", async () => {
  const source = createDatabaseDouble({
    ledger_executions: [{ id: "execution-1",
quantity: "1.00" }],
    ledger_orders: [{ id: "order-1",
status: "FILLED" }],
  })
  const target = createDatabaseDouble({}, async () => {
    source.replace({
      collection: "ledger_executions",
      record: { id: "execution-1",
quantity: "2.00" },
    })
  })
  await assert.rejects(
    () => migrateLedgerProvider({
      sourceDatabase: source,
      targetDatabase: target,
      collections: ["ledger_executions", "ledger_orders"],
    }),
    (error) => error.code === "LEDGER_PROVIDER_MIGRATION_INTEGRITY_MISMATCH"
      && error.context.stage === "source-stability",
  )
})

it("migrates collections larger than one page with bounded reads", async () => {
  const source = createDatabaseDouble({
    ledger_executions: Array.from({ length: 1_201 }, (...callbackArguments) => {
      const [, index] = callbackArguments
      return {
        id: `execution-${String(index).padStart(5, "0")}`,
        quantity: `${index}.00000000`,
      }
    }),
  })
  const target = createDatabaseDouble()
  const result = await migrateLedgerProvider({
    sourceDatabase: source,
    targetDatabase: target,
    collections: ["ledger_executions"],
  })
  assert.equal(result.collections[0].count, 1_201)
  assert.equal(result.collections[0].inserted, 1_201)
  assert.equal((await target.readMany({
    collection: "ledger_executions",
    query: { limit: 1_500 },
  })).length, 1_201)
})
