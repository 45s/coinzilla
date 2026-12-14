import assert from "node:assert/strict"
import { it } from "node:test"
import { prepareLedgerPersistence } from "./prepare-ledger-persistence.js"

it("rejects SQLite Ledger persistence before opening a provider", async () => {
  let opened = false
  const result = await prepareLedgerPersistence({
    env: {},
    persistenceConfig: {
      ledger: {
        provider: "sqlite",
        enabled: true,
        required: false,
      },
    },
    createDatabase: () => {
      opened = true
      throw new Error("A rejected SQLite provider must never be opened.")
    },
    createSqliteProvider: () => {
      opened = true
      throw new Error("A rejected SQLite provider must never be opened.")
    },
    logger: {
      info() {},
      error() {},
    },
  })

  assert.equal(result.available, false, "Ledger must fail closed instead of silently switching away from MongoDB.")
  assert.equal(result.code, "HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED")
  assert.equal(opened, false, "No SQLite database or provider may be opened.")
})

it("keeps the optional MongoDB Ledger profile independently disableable", async () => {
  let opened = false
  const result = await prepareLedgerPersistence({
    env: {},
    persistenceConfig: {
      ledger: {
        provider: "mongodb",
        enabled: false,
        required: false,
      },
    },
    createDatabase: () => {
      opened = true
      throw new Error("A disabled profile must not be opened.")
    },
    logger: {
      info() {},
      error() {},
    },
  })

  assert.equal(result.available, false)
  assert.equal(result.code, "LEDGER_PERSISTENCE_DISABLED")
  assert.equal(opened, false)
})
