import assert from "node:assert/strict"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it } from "node:test"
import { prepareLedgerPersistence } from "./prepare-ledger-persistence.js"
import { verifyLedgerExecutionRepositoryContract } from "../../../test/support/ledger-execution-repository-contract.js"

function createDatabaseDouble() {
  const records = new Map()
  const key = ({ collection, id }) => `${collection}:${id}`
  return {
    connected: false,
    closed: false,
    async connect() {
      this.connected = true
    },
    async close() {
      this.closed = true
    },
    async create({ collection, record }) {
      records.set(key({ collection,
id: record.id }), { ...record })
      return { ...record }
    },
    async readOne({ collection, id }) {
      return records.get(key({ collection,
id })) ?? null
    },
    async update({ collection, id, changes }) {
      const existing = records.get(key({ collection,
id }))
      if (!existing) {return null}
      const updated = { ...existing,
...changes }
      records.set(key({ collection,
id }), updated)
      return updated
    },
    async delete({ collection, id }) {
      return records.delete(key({ collection,
id }))
    },
    async readMany() {
      return []
    },
  }
}

it("uses the provider-neutral Ledger repositories with an isolated SQLite database", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harvester-ledger-sqlite-"))
  const database = createDatabaseDouble()
  let providerOptions
  try {
    const result = await prepareLedgerPersistence({
      tradingMode: "testnet",
      env: { HARVESTER_DATABASE_DIRECTORY: directory },
      persistenceConfig: {
        ledger: { provider: "sqlite",
enabled: true,
required: false },
      },
      createDatabase: ({ provider }) => {
        providerOptions = provider
        return database
      },
      createSqliteProvider: (options) => options,
      logger: { info() {},
error() {} },
    })

    assert.equal(result.available, true)
    assert.equal(result.provider, "sqlite")
    assert.equal(providerOptions.filename, join(directory, "testnet", "ledger.db"))
    assert.equal(database.connected, true)
    assert.equal(typeof result.executionRepository.upsertExecution, "function")
    const status = await result.getStorageStatus()
    assert.equal(status.state, "connected")
    assert.equal(status.provider, "sqlite")
    assert.deepEqual(status.collections, {
      executions: false,
      orders: false,
      syncCursors: false,
      syncStatuses: false,
    })
    await result.close()
    assert.equal(database.closed, true)
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})

it("does not open a provider when the optional Ledger profile is disabled", async () => {
  let opened = false
  const result = await prepareLedgerPersistence({
    env: {},
    persistenceConfig: {
      ledger: { provider: "mongodb",
enabled: false,
required: false },
    },
    createDatabase: () => {
      opened = true
      throw new Error("must not open a disabled provider")
    },
    logger: { info() {},
error() {} },
  })

  assert.equal(result.available, false)
  assert.equal(result.code, "LEDGER_PERSISTENCE_DISABLED")
  assert.equal((await result.getStorageStatus()).state, "disabled")
  assert.equal(opened, false)
})

it("verifies real SQLite CRUD and reopens the same Ledger database after close", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harvester-ledger-sqlite-real-"))
  const env = {
    TRADING_MODE: "testnet",
    HARVESTER_DATABASE_DIRECTORY: directory,
  }
  const persistenceConfig = {
    ledger: { provider: "sqlite",
enabled: true,
required: false },
  }
  try {
    const first = await prepareLedgerPersistence({
      env,
      tradingMode: "testnet",
      persistenceConfig,
      logger: { info() {},
error() {} },
    })
    assert.equal(first.available, true)
    assert.equal(first.provider, "sqlite")
    assert.equal((await first.getStorageStatus()).state, "connected")
    const contract = await verifyLedgerExecutionRepositoryContract({
      executionRepository: first.executionRepository,
      environment: "testnet",
      cleanup: false,
    })
    await first.close()

    const filename = join(directory, "testnet", "ledger.db")
    assert.equal((await stat(filename)).isFile(), true)

    const restarted = await prepareLedgerPersistence({
      env,
      tradingMode: "testnet",
      persistenceConfig,
      logger: { info() {},
error() {} },
    })
    assert.equal(restarted.available, true)
    const restartedStatus = await restarted.getStorageStatus()
    assert.equal(restartedStatus.state, "connected")
    assert.equal(restartedStatus.collections.executions, true)
    const executions = await restarted.executionRepository.listExecutions({
      scope: contract.scope,
      direction: "asc",
    })
    assert.equal(executions.length, 1, "The immutable Ledger execution must survive a provider restart.")
    assert.equal(executions[0].price.amount, "0.00000123")
    assert.equal(executions[0].quantity.amount, "123.45")
    assert.equal(executions[0].quoteQuantity.amount, "0.0001518435")
    await restarted.close()
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})

it("reports invalid Ledger SQLite environment selection as misconfigured before opening a provider", async () => {
  let opened = false
  const result = await prepareLedgerPersistence({
    tradingMode: "unknown",
    env: {},
    persistenceConfig: {
      ledger: { provider: "sqlite",
enabled: true,
required: false },
    },
    createDatabase: () => {
      opened = true
      throw new Error("provider must not open")
    },
    logger: { info() {},
error() {} },
  })
  assert.equal(result.state, "misconfigured")
  assert.equal(result.code, "LEDGER_SQLITE_TRADING_MODE_INVALID")
  assert.equal((await result.getStorageStatus()).state, "misconfigured")
  assert.equal(opened, false)
})
