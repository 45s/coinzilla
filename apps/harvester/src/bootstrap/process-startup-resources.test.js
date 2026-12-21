import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createHarvesterPersistenceComposition } from "../persistence/infrastructure/architecture/persistence-composition.js"
import {
  acquireEnvironmentProcessLocks,
  acquireProcessStartupResources,
  ensureProcessJournalReady,
  prepareOrderHistoryPersistenceResources,
  prepareProcessLedgerPersistence,
} from "./process-startup-resources.js"

nodeTest("prepares required Ledger persistence before startup history preflight", async () => {
  const persistenceComposition = createHarvesterPersistenceComposition({
    env: {},
    components: {
      ledger: { enabled: true },
      localTradingHistory: { enabled: false },
    },
  })
  const ledgerPersistence = { available: true }
  const resources = {
    appConfig: {
      components: {
        ledger: { enabled: true },
        localTradingHistory: { enabled: false },
      },
    },
    persistenceConfig: persistenceComposition.profiles,
    persistenceComposition,
    runtimeConfig: {
      tradingMode: "testnet",
    },
  }
  let preparationCalls = 0
  await prepareProcessLedgerPersistence({
    resources,
    options: {
      env: { TRADING_MODE: "testnet" },
      prepareLedgerPersistence: async (input) => {
        preparationCalls += 1
        assert.equal(input.tradingMode, "testnet")
        assert.equal(input.persistenceComposition, persistenceComposition)
        return ledgerPersistence
      },
    },
    logger: {},
  })

  assert.deepEqual(resources.requiredLedgerStores, ["mongodb"])
  assert.equal(resources.ledgerPersistence, ledgerPersistence)
  assert.equal(preparationCalls, 1)
  const cached = await persistenceComposition.initializeOnce("ledger", async () => ({ available: false }))
  assert.equal(cached, ledgerPersistence, "The post-runtime API must reuse the same preflight Ledger connection.")
})

nodeTest("does not prepare Ledger persistence when no Ledger store is required", async () => {
  const persistenceComposition = createHarvesterPersistenceComposition({
    env: {},
    components: {
      ledger: { enabled: false },
      localTradingHistory: { enabled: false },
    },
  })
  const resources = {
    appConfig: {
      components: {
        ledger: { enabled: false },
        localTradingHistory: { enabled: false },
      },
    },
    persistenceConfig: persistenceComposition.profiles,
    persistenceComposition,
  }
  let preparationCalls = 0
  await prepareProcessLedgerPersistence({
    resources,
    options: {
      env: {},
      prepareLedgerPersistence: async () => {
        preparationCalls += 1
        return { available: true }
      },
    },
    logger: {},
  })

  assert.deepEqual(resources.requiredLedgerStores, [])
  assert.equal(resources.ledgerPersistence, null)
  assert.equal(preparationCalls, 0)
})

nodeTest("requires Journal readiness and durable flush capability before process startup", async () => {
  await assert.rejects(
    ensureProcessJournalReady({
      journalService: {
        ready: Promise.resolve({ ok: true }),
      },
    }),
    /ready Journal with durable flush\(\) support/,
    "A Journal without durable flush support must block process startup.",
  )
  await assert.rejects(
    ensureProcessJournalReady({
      journalService: {
        flush: async () => ({ ok: true }),
        ready: Promise.resolve({ ok: false }),
      },
    }),
    /Journal is unavailable/,
    "A failed Journal readiness result must block process startup.",
  )
  await assert.doesNotReject(ensureProcessJournalReady({
    journalService: {
      flush: async () => ({ ok: true }),
      ready: Promise.resolve({ ok: true }),
    },
  }))
})

nodeTest("keeps optional order-history persistence failure non-blocking and diagnosable", async () => {
  const logged = []
  const result = await prepareOrderHistoryPersistenceResources({
    runtimeConfig: {
      tradingMode: "testnet",
    },
    env: {
      HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true",
    },
    logger: {
      error: (entry) => logged.push(entry),
    },
    eventBus: {},
    prepareOrderHistoryPersistence: async () => {
      throw new Error("SQLite unavailable")
    },
    processIdentity: {
      runtimeSessionId: "session-1",
    },
    errorBuffer: [],
  })
  assert.equal(result.available, false, "Optional order-history persistence must not block Harvester startup.")
  assert.equal(result.state, "initialization_failed", "The persistence profile must expose its initialization failure state.")
  assert.equal(result.code, "HARVESTER_ORDER_HISTORY_PERSISTENCE_INITIALIZATION_FAILED")
  assert.equal(logged.length, 1, "The unavailable optional persistence must be logged.")
  assert.equal(logged[0].errorCode, "HARVESTER_ORDER_HISTORY_PERSISTENCE_INITIALIZATION_FAILED")
})

nodeTest("rolls back acquired provider locks in reverse order when later acquisition fails", async () => {
  const calls = []
  const providers = [
    {
      providerType: "BINANCE",
      providerInstanceId: "provider-1",
      accountId: "account-1",
      environment: "TESTNET",
    },
    {
      providerType: "BINANCE",
      providerInstanceId: "provider-2",
      accountId: "account-2",
      environment: "TESTNET",
    },
  ]
  await assert.rejects(
    acquireEnvironmentProcessLocks({
      providers,
      logger: {},
      acquireProcessLock: async ({ providerInstanceId }) => {
        calls.push(["acquire", providerInstanceId])
        if (providerInstanceId === "provider-2") {
          throw new Error("Second provider lock is already held")
        }
        return {
          ok: true,
          release: async () => {
            calls.push(["release", providerInstanceId])
            return {
              ok: true,
              released: true,
            }
          },
        }
      },
    }),
    /Second provider lock is already held/,
  )
  assert.deepEqual(calls, [
    ["acquire", "provider-1"],
    ["acquire", "provider-2"],
    ["release", "provider-1"],
  ], "Previously acquired provider locks must be rolled back after later acquisition fails.")
})

nodeTest("reports explicitly disabled order-history persistence without invoking its adapter", async () => {
  let prepared = false
  const result = await prepareOrderHistoryPersistenceResources({
    runtimeConfig: { tradingMode: "testnet" },
    env: {},
    logger: {},
    eventBus: {},
    prepareOrderHistoryPersistence: async () => {
      prepared = true
      return {}
    },
    processIdentity: { runtimeSessionId: "session-1" },
    errorBuffer: [],
    persistenceConfig: {
      tradingHistory: { provider: "sqlite",
enabled: false,
required: false },
    },
  })
  assert.equal(result.available, false)
  assert.equal(result.state, "disabled")
  assert.equal(result.code, "HARVESTER_TRADING_HISTORY_DISABLED")
  assert.equal(prepared, false)
})

nodeTest("keeps SQLite closed when its component is OFF even if a stale environment override says true", async () => {
  let prepared = false
  const env = {
    HARVESTER_LOCAL_TRADING_HISTORY_ENABLED: "true",
  }
  const persistenceComposition = createHarvesterPersistenceComposition({
    env,
    components: {
      localTradingHistory: { enabled: false },
      ledger: { enabled: true },
    },
  })
  const result = await prepareOrderHistoryPersistenceResources({
    runtimeConfig: { tradingMode: "testnet" },
    env,
    logger: {},
    eventBus: {},
    prepareOrderHistoryPersistence: async () => {
      prepared = true
      return {}
    },
    processIdentity: { runtimeSessionId: "session-sqlite-disabled" },
    errorBuffer: [],
    persistenceComposition,
  })

  assert.equal(persistenceComposition.profiles.tradingHistory.enabled, false, "The explicit component OFF must override a stale environment ON.")
  assert.equal(result.state, "disabled", "The startup resource must expose a disabled profile, not an initialization failure.")
  assert.equal(result.code, "HARVESTER_TRADING_HISTORY_DISABLED")
  assert.equal(prepared, false, "The SQLite preparation adapter must never be invoked while the component is OFF.")
  assert.equal(persistenceComposition.profiles.ledger.enabled, true, "The independent MongoDB Ledger component must remain enabled.")
})


nodeTest("keeps disabled history persistence optional when diagnostic logging throws", async () => {
  const result = await prepareOrderHistoryPersistenceResources({
    persistenceConfig: {
      tradingHistory: {
        enabled: false,
        provider: "sqlite",
      },
    },
    logger: {
      info() {
        throw new Error("optional logger unavailable")
      },
    },
  })

  assert.equal(result.available, false)
  assert.equal(result.code, "HARVESTER_TRADING_HISTORY_DISABLED")
})

nodeTest("keeps persistence initialization failures safe when error logging throws", async () => {
  const result = await prepareOrderHistoryPersistenceResources({
    runtimeConfig: {
      tradingMode: "testnet",
    },
    processIdentity: {
      runtimeSessionId: "order-history-failure-test",
    },
    persistenceConfig: {
      tradingHistory: {
        enabled: true,
        provider: "sqlite",
      },
    },
    prepareOrderHistoryPersistence: async () => {
      const error = new Error("invalid persistence profile")
      error.code = "HARVESTER_PERSISTENCE_INVALID_PROFILE"
      throw error
    },
    logger: {
      error() {
        throw new Error("optional logger unavailable")
      },
    },
  })

  assert.equal(result.available, false)
  assert.equal(result.state, "misconfigured")
  assert.equal(result.code, "HARVESTER_PERSISTENCE_INVALID_PROFILE")
})

nodeTest("keeps Ledger optional when its configured adapter is not installed", async () => {
  const resources = {
    appConfig: {
      components: {
        ledger: { enabled: true },
        localTradingHistory: { enabled: false },
      },
    },
    persistenceConfig: {
      ledger: { enabled: true },
      tradingHistory: { enabled: false },
    },
  }

  await prepareProcessLedgerPersistence({
    options: {},
    resources,
  })

  assert.deepEqual(resources.requiredLedgerStores, ["mongodb"])
  assert.equal(resources.ledgerPersistence, null)
})

nodeTest("reports incomplete process-lock rollback when acquired locks cannot release", async () => {
  const providers = [
    {
      providerType: "binance",
      providerInstanceId: "binance-primary",
      accountId: "account-one",
      environment: "testnet",
    },
    {
      providerType: "bitunix",
      providerInstanceId: "bitunix-primary",
      accountId: "account-two",
      environment: "testnet",
    },
    {
      providerType: "okx",
      providerInstanceId: "okx-primary",
      accountId: "account-three",
      environment: "testnet",
    },
  ]
  let acquisitions = 0

  await assert.rejects(
    acquireEnvironmentProcessLocks({
      providers,
      acquireProcessLock: async () => {
        acquisitions += 1
        if (acquisitions === 1) {
          return {
            ok: true,
            release: async () => ({
              ok: false,
              errors: [],
            }),
          }
        }
        if (acquisitions === 2) {
          return {
            ok: true,
            release: async () => {
              throw new Error("release failed")
            },
          }
        }
        throw new Error("third provider lock failed")
      },
    }),
    (error) => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors.length, 3)
      assert.match(error.message, /rollback cleanup was incomplete/)
      return true
    },
  )
})

function createOperationalStateAppConfig() {
  return {
    brokers: {
      instances: [{
        providerInstanceId: "binance-primary",
        providerType: "binance",
        accountId: "account-one",
        environment: "testnet",
        credentials: {
          apiKeyEnv: "BINANCE_API_KEY",
          apiSecretEnv: "BINANCE_API_SECRET_KEY",
        },
      }],
    },
    components: {
      recoveryOperationStore: { enabled: true },
      ledger: { enabled: false },
      localTradingHistory: { enabled: false },
    },
    strategies: {
      CG_coinGrabber: {
        settings: {
          processRecovery: {
            enabled: true,
          },
        },
      },
    },
  }
}

function createOperationalStateStartupInput({ resources } = {}) {
  return {
    options: {
      createEventBus: () => ({}),
      loadConfig: async () => createOperationalStateAppConfig(),
      env: {
        TRADING_MODE: "testnet",
        BINANCE_API_KEY: "test-key",
        BINANCE_API_SECRET_KEY: "test-secret",
      },
      acquireProcessLock: async () => ({
        ok: true,
        release: async () => ({
          ok: true,
          released: true,
        }),
      }),
      logger: {},
      processIdentity: {
        runtimeSessionId: "operational-state-failure-test",
      },
      providerAdapterFactories: {
        binance: () => ({}),
      },
      createOperationalStateStore: async () => {
        throw new Error("operational state store unavailable")
      },
    },
    resources,
    processStartedDataResult: {
      ok: true,
      data: {},
    },
  }
}

nodeTest("records operational-state initialization failure before failing startup", async () => {
  const resources = {}

  await assert.rejects(
    acquireProcessStartupResources(
      createOperationalStateStartupInput({ resources }),
    ),
    (error) => {
      assert.equal(error.code, "PROCESS_OPERATIONAL_STATE_STORE_CREATE_FAILED")
      assert.equal(error.cause.message, "operational state store unavailable")
      return true
    },
  )

  assert.ok(resources.persistenceComposition)
  assert.equal(resources.operationalStateStore, undefined)
})
