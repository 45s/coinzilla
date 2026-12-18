import assert from "node:assert/strict"
import { it } from "node:test"
import { resolveHarvesterPersistenceConfig } from "./persistence-config.js"

it("keeps SQLite history disabled by default while MongoDB Ledger remains independently enabled", () => {
  const config = resolveHarvesterPersistenceConfig({ env: {} })
  assert.deepEqual(config.tradingHistory, {
    provider: "sqlite",
    enabled: false,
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
  assert.equal(Object.isFrozen(config.ledger), true, "The Ledger profile must remain immutable when SQLite history is paused.")
})

it("supports explicit independent enablement and disablement of optional persistence profiles", () => {
  const config = resolveHarvesterPersistenceConfig({
    env: {
      HARVESTER_TRADING_HISTORY_PERSISTENCE_ENABLED: "true",
      HARVESTER_LEDGER_PERSISTENCE_ENABLED: "false",
    },
  })
  assert.equal(config.tradingHistory.enabled, true, "An explicit true override must re-enable SQLite trading history when deliberately requested.")
  assert.equal(config.ledger.enabled, false, "Disabling Ledger must not depend on the SQLite history switch.")
  assert.equal(config.operationalState.enabled, true, "The fixed Operational State Store provider must remain independently available.")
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

it("uses named component switches as defaults while preserving explicit environment overrides", () => {
  const components = {
    tradingHistorySQLite: { enabled: false },
    ledgerMongoDB: { enabled: false },
  }
  const configured = resolveHarvesterPersistenceConfig({ env: {}, components })
  assert.equal(configured.tradingHistory.enabled, false, "The named SQLite component must disable only trading-history persistence.")
  assert.equal(configured.ledger.enabled, false, "The named MongoDB component must disable Ledger independently.")

  const overridden = resolveHarvesterPersistenceConfig({
    env: {
      HARVESTER_TRADING_HISTORY_PERSISTENCE_ENABLED: "true",
      HARVESTER_LEDGER_PERSISTENCE_ENABLED: "true",
    },
    components,
  })
  assert.equal(overridden.tradingHistory.enabled, true, "An explicit environment override must take precedence over the static SQLite component default.")
  assert.equal(overridden.ledger.enabled, true, "An explicit environment override must take precedence over the static Ledger component default.")
})

it("rejects malformed named component switches before resolving persistence profiles", () => {
  assert.throws(
    () => resolveHarvesterPersistenceConfig({
      env: {},
      components: { tradingHistorySQLite: { enabled: "false" } },
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_COMPONENT_BOOLEAN_INVALID",
    "A string-valued SQLite component switch must fail instead of being treated as a truthy enablement.",
  )
  assert.throws(
    () => resolveHarvesterPersistenceConfig({ env: {}, components: null }),
    (error) => error.code === "HARVESTER_PERSISTENCE_COMPONENTS_INVALID",
    "Persistence profile resolution must reject a malformed component configuration object.",
  )
  assert.throws(
    () => resolveHarvesterPersistenceConfig({
      env: {},
      components: { tradingHistorySQLite: null },
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_COMPONENT_INVALID",
    "A null SQLite component must fail rather than silently use the default.",
  )
})
