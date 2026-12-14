import assert from "node:assert/strict"
import { it } from "node:test"
import { assertHarvesterPersistenceCapabilities, HARVESTER_PERSISTENCE_CAPABILITIES } from "./persistence-capabilities.js"

it("accepts SQLite and MongoDB for generic Ledger CRUD requirements", () => {
  for (const providerName of ["sqlite", "mongodb"]) {
    const capabilities = assertHarvesterPersistenceCapabilities({
      profileName: "ledger",
      providerName,
    })
    assert.equal(capabilities.recordCrud, true)
    assert.equal(capabilities.uniqueRecordIdentity, true)
    assert.equal(capabilities.readAfterWrite, true)
    assert.equal(capabilities.atomicWrites, true)
    assert.equal(capabilities.transactions, providerName === "sqlite")
    assert.equal(capabilities.consistentReads, true)
    assert.equal(capabilities.persistenceHealth, true)
    assert.equal(capabilities.idempotentOperations, false)
  }
})

it("rejects MongoDB for the existing relational trading-history schema and migration contract", () => {
  assert.throws(
    () => assertHarvesterPersistenceCapabilities({
      profileName: "tradingHistory",
      providerName: "mongodb",
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_CAPABILITY_UNSUPPORTED",
  )
})

it("keeps the append-only Operational State Store on its verified JSONL durability contract", () => {
  const capabilities = assertHarvesterPersistenceCapabilities({
    profileName: "operationalState",
    providerName: "jsonl",
  })
  assert.equal(capabilities.durableAppend, true)
  assert.equal(capabilities.verifiedCheckpoint, true)
  assert.equal(capabilities.recoveryReplay, true)
  assert.equal(capabilities.crashConsistency, true)
  assert.equal(capabilities.orderedAppend, true)
  assert.equal(capabilities.transactions, false)
  assert.throws(
    () => assertHarvesterPersistenceCapabilities({
      profileName: "operationalState",
      providerName: "sqlite",
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_CAPABILITY_UNSUPPORTED",
  )
})

it("does not claim multi-record transactions for the default MongoDB provider", () => {
  const capabilities = HARVESTER_PERSISTENCE_CAPABILITIES.mongodb
  assert.equal(capabilities.transactions, false)
  assert.equal(capabilities.atomicWrites, true)
  assert.equal(capabilities.consistentReads, true)
})
