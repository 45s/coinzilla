import assert from "node:assert/strict"
import { it } from "node:test"
import { resolveHarvesterPersistenceConfig } from "./persistence-config.js"

it("resolves the existing SQLite history and MongoDB Ledger defaults without leaking provider settings into app config", () => {
  const config = resolveHarvesterPersistenceConfig({ env: {} })
  assert.deepEqual(config.tradingHistory, {
    provider: "sqlite",
    enabled: true,
    required: false,
  })
  assert.deepEqual(config.ledger, {
    provider: "mongodb",
    enabled: true,
    required: false,
  })
  assert.deepEqual(config.operationalState, {
    provider: "jsonl",
    enabled: true,
    required: false,
  })
  assert.equal(Object.isFrozen(config), true)
  assert.equal(Object.isFrozen(config.ledger), true)
})

it("supports independent disablement of optional persistence profiles", () => {
  const config = resolveHarvesterPersistenceConfig({
    env: {
      HARVESTER_TRADING_HISTORY_PERSISTENCE_ENABLED: "false",
      HARVESTER_LEDGER_PERSISTENCE_ENABLED: "false",
    },
  })
  assert.equal(config.tradingHistory.enabled, false)
  assert.equal(config.ledger.enabled, false)
  assert.equal(config.operationalState.enabled, true)
})

it("keeps Ledger on MongoDB and rejects SQLite selection", () => {
  const config = resolveHarvesterPersistenceConfig({ env: {} })
  assert.equal(config.ledger.provider, "mongodb", "Ledger must default to the explicitly selected MongoDB provider.")

  const explicitMongo = resolveHarvesterPersistenceConfig({
    env: { HARVESTER_LEDGER_PERSISTENCE_PROVIDER: "mongodb" },
  })
  assert.equal(explicitMongo.ledger.provider, "mongodb", "An explicit MongoDB selection must remain supported.")

  assert.throws(
    () => resolveHarvesterPersistenceConfig({
      env: { HARVESTER_LEDGER_PERSISTENCE_PROVIDER: "sqlite" },
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED",
    "Ledger must not silently fall back to SQLite when MongoDB is unavailable.",
  )
})

it("rejects unsupported providers and non-canonical boolean values", () => {
  assert.throws(
    () => resolveHarvesterPersistenceConfig({
      env: { HARVESTER_TRADING_HISTORY_PROVIDER: "mongodb" },
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED",
  )
  assert.throws(
    () => resolveHarvesterPersistenceConfig({
      env: { HARVESTER_LEDGER_PERSISTENCE_ENABLED: "yes" },
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_BOOLEAN_INVALID",
  )
  assert.throws(
    () => resolveHarvesterPersistenceConfig({
      env: { HARVESTER_OPERATIONAL_STATE_PROVIDER: "mongodb" },
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED",
  )
})
