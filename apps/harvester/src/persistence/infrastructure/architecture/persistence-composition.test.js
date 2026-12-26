import assert from "node:assert/strict"
import { it } from "node:test"
import { createHarvesterPersistenceComposition } from "./persistence-composition.js"
import { assertRequiredPersistenceReady } from "./persistence-health.js"

it("resolves profiles once and reports a full persistence operating profile", () => {
  const composition = createHarvesterPersistenceComposition({ env: { HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true" } })
  assert.equal(composition.profiles.tradingHistory.provider, "sqlite")
  assert.equal(composition.profiles.ledger.provider, "mongodb")
  assert.equal(composition.profiles.operationalState.required, false)

  composition.reportHealth("tradingHistory", { state: "connected" })
  composition.reportHealth("ledger", { state: "connected" })
  composition.reportHealth("operationalState", { state: "not_required" })

  const health = composition.getHealthSnapshot()
  assert.equal(health.operatingProfile, "full")
  assert.equal(health.profiles.ledger.available, true)
})

it("distinguishes optional persistence degradation from required persistence failure", () => {
  const optional = createHarvesterPersistenceComposition({ env: { HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true" } })
  optional.reportHealth("tradingHistory", { state: "connected" })
  optional.reportHealth("ledger", {
    state: "not_configured",
    code: "LEDGER_MONGODB_NOT_CONFIGURED",
  })
  optional.reportHealth("operationalState", { state: "not_required" })
  assert.equal(optional.getHealthSnapshot().operatingProfile, "optional_degraded")

  const required = createHarvesterPersistenceComposition({
    env: {},
    operationalStateRequired: true,
  })
  const status = required.reportHealth("operationalState", {
    state: "unavailable",
    code: "HARVESTER_OPERATIONAL_STATE_UNAVAILABLE",
  })
  assert.equal(required.getHealthSnapshot().operatingProfile, "required_unavailable")
  assert.throws(
    () => assertRequiredPersistenceReady({ status }),
    (error) => error.code === "HARVESTER_REQUIRED_PERSISTENCE_UNAVAILABLE",
  )
})

it("routes provider construction through the selected validated profile", () => {
  const composition = createHarvesterPersistenceComposition({ env: {} })
  const provider = { providerName: "mongo-provider" }
  assert.equal(composition.createProvider({
    profileName: "ledger",
    factories: { mongodb: () => provider },
  }), provider)
  assert.throws(
    () => composition.createProvider({
      profileName: "unknown",
      factories: {},
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_PROFILE_UNKNOWN",
  )
})

it("reports explicitly disabled optional persistence separately from unavailable providers", () => {
  const composition = createHarvesterPersistenceComposition({
    env: { HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "false" },
  })
  composition.reportHealth("tradingHistory", {
    state: "disabled",
    code: "HARVESTER_TRADING_HISTORY_DISABLED",
  })
  composition.reportHealth("ledger", { state: "connected" })
  composition.reportHealth("operationalState", { state: "not_required" })
  assert.equal(composition.getHealthSnapshot().operatingProfile, "optional_disabled")
})

it("reports a misconfigured optional provider without treating it as connected", () => {
  const composition = createHarvesterPersistenceComposition({ env: { HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true" } })
  composition.reportHealth("tradingHistory", { state: "connected" })
  composition.reportHealth("ledger", {
    state: "misconfigured",
    code: "LEDGER_SQLITE_TRADING_MODE_INVALID",
  })
  composition.reportHealth("operationalState", { state: "not_required" })
  const health = composition.getHealthSnapshot()
  assert.equal(health.operatingProfile, "optional_degraded")
  assert.equal(health.profiles.ledger.available, false)
  assert.equal(health.profiles.ledger.code, "LEDGER_SQLITE_TRADING_MODE_INVALID")
})

it("keeps the ADR-0001 Operational State Store outside database provider construction", () => {
  const composition = createHarvesterPersistenceComposition({
    env: {},
    operationalStateRequired: true,
  })
  assert.throws(
    () => composition.createProvider({
      profileName: "operationalState",
      factories: { jsonl: () => ({}) },
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_PROFILE_NOT_DATABASE",
  )
})

it("reports provider initialization failure separately from a connected or misconfigured profile", () => {
  const composition = createHarvesterPersistenceComposition({ env: { HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true" } })
  composition.reportHealth("tradingHistory", { state: "connected" })
  composition.reportHealth("ledger", {
    state: "initialization_failed",
    code: "LEDGER_MONGODB_UNAVAILABLE",
  })
  composition.reportHealth("operationalState", { state: "not_required" })
  const health = composition.getHealthSnapshot()
  assert.equal(health.operatingProfile, "optional_degraded")
  assert.equal(health.profiles.ledger.state, "initialization_failed")
  assert.equal(health.profiles.ledger.available, false)
})

it("shares one in-flight initialization and never duplicates profile resources", async () => {
  const composition = createHarvesterPersistenceComposition({ env: { HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true" } })
  const resource = { close() {} }
  let calls = 0
  const initialize = async () => {
    calls += 1
    await Promise.resolve()
    return resource
  }
  const [first, second] = await Promise.all([
    composition.initializeOnce("tradingHistory", initialize),
    composition.initializeOnce("tradingHistory", initialize),
  ])
  assert.equal(first, resource)
  assert.equal(second, resource)
  assert.equal(calls, 1)
})

it("does not retry a failed profile initialization implicitly", async () => {
  const composition = createHarvesterPersistenceComposition({ env: {} })
  const failure = new Error("provider initialization failed")
  let calls = 0
  const initialize = async () => {
    calls += 1
    throw failure
  }
  await assert.rejects(composition.initializeOnce("ledger", initialize), failure)
  await assert.rejects(composition.initializeOnce("ledger", initialize), failure)
  assert.equal(calls, 1)
})

it("composes independent local trading-history and Ledger component selections", () => {
  const composition = createHarvesterPersistenceComposition({
    env: {},
    components: {
      localTradingHistory: { enabled: false },
      ledger: { enabled: true },
    },
  })
  assert.equal(composition.profiles.tradingHistory.enabled, false, "Disabling SQLite history must not disable the Ledger profile.")
  assert.equal(composition.profiles.ledger.enabled, true, "MongoDB Ledger must remain enabled independently of SQLite history.")
})
